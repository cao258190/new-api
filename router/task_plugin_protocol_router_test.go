package router

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/controller"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/billing_setting"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

func TestHostProtocolRegistryDrivesProtocolRoutesOnce(t *testing.T) {
	engine := gin.New()
	SetTaskPluginProtocolRouter(engine)

	expected := []string{
		"POST /v1/responses",
		"GET /v1/responses/:response_id",
		"POST /v1/videos",
		"GET /v1/videos/:task_id",
		"GET /v1/videos/:task_id/content",
		"HEAD /v1/videos/:task_id/content",
		"POST /v1/images/generations",
		"POST /v1/images/edits",
		"POST /v1/images/tasks",
		"GET /v1/images/tasks/:task_id",
		"GET /v1/images/tasks/:task_id/content/:index",
		"HEAD /v1/images/tasks/:task_id/content/:index",
	}
	actual := make([]string, 0, len(engine.Routes()))
	for _, route := range engine.Routes() {
		actual = append(actual, fmt.Sprintf("%s %s", route.Method, route.Path))
	}
	sort.Strings(expected)
	sort.Strings(actual)
	assert.Equal(t, expected, actual)
}

// The upstream is called only after the worker starts. The queue survives
// the create request, stores a large image outside Task.Data and settles on
// the completed image count instead of the requested count.
func TestImageTaskProtocol(t *testing.T) {
	h := newRelayHarness(t)
	oldAddress := system_setting.TaskPublicAddress
	system_setting.TaskPublicAddress = h.gateway.URL
	t.Cleanup(func() { system_setting.TaskPublicAddress = oldAddress })
	require.NoError(t, model.DB.AutoMigrate(&model.ImageJob{}))
	t.Setenv("IMAGE_TASK_DATA_DIR", t.TempDir())
	t.Setenv("IMAGE_TASK_WORKERS", "1")

	billingExpr := billing_setting.PluginBillingExprOption
	saved, err := common.Marshal(billing_setting.GetPluginBillingExprCopy())
	require.NoError(t, err)
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{
		billingExpr: `{"gpt-image::gpt-image-2.5-sunburst":"tier(\"image\", u(\"image_count\") * 0.1)"}`,
	}))
	t.Cleanup(func() {
		assert.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{billingExpr: string(saved)}))
	})
	ch := h.newChannel(constant.ChannelTypeOpenAI, "fake-gpt-upstream-key")
	ch.Models = "gpt-image-2.5-sunburst"
	h.install(t, ch)
	var pngBytes bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.NoCompression}
	require.NoError(t, encoder.Encode(&pngBytes, image.NewRGBA(image.Rect(0, 0, 600, 600))))
	fixture := base64.StdEncoding.EncodeToString(pngBytes.Bytes())
	h.upstream.respond = func(w http.ResponseWriter, _ int, req capturedRequest) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(req.Body, "fail-this-task") {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = io.WriteString(w, `{"error":{"message":"private provider details"}}`)
			return
		}
		// Counting payloads handles a compatible upstream's split URL
		// and Base64 entries without charging for two images.
		_, _ = fmt.Fprintf(w, `{"data":[{"b64_json":%q},{"url":"https://example.invalid/unused"},{"revised_prompt":"no payload"}]}`, fixture)
	}
	other := model.User{Username: "other-image-task", AffCode: "other-image-task", Status: common.UserStatusEnabled, Group: "default", Quota: 1_000_000}
	require.NoError(t, model.DB.Create(&other).Error)
	otherToken := model.Token{UserId: other.Id, Key: "otherimagetaskkey", Status: common.TokenStatusEnabled, ExpiredTime: -1, UnlimitedQuota: true}
	require.NoError(t, model.DB.Create(&otherToken).Error)

	const path = "/v1/images/tasks"
	call := func(method, path, key, idem, contentType string, body io.Reader) (int, http.Header, []byte) {
		t.Helper()
		req, err := http.NewRequest(method, h.gateway.URL+path, body)
		require.NoError(t, err)
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		if idem != "" {
			req.Header.Set("Idempotency-Key", idem)
		}
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		resp, err := h.gateway.Client().Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		data, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		return resp.StatusCode, resp.Header, data
	}
	create := func(idem, body string) (int, http.Header, []byte) {
		t.Helper()
		return call(http.MethodPost, path, relayTestToken, idem, "application/json", strings.NewReader(body))
	}
	const request = `{"model":"gpt-image-2.5-sunburst","prompt":"red teapot","n":2,"output_compression":0}`
	status, hdr, body := create("test-image-1", request)
	require.Equal(t, http.StatusAccepted, status, string(body))
	location := hdr.Get("Location")
	assert.Equal(t, "queued", gjson.GetBytes(body, "status").String())
	assert.Empty(t, h.upstream.captured())
	reserved, err := model.GetUserQuota(h.userID, true)
	require.NoError(t, err)
	assert.Equal(t, 100_000_000-int(0.2*common.QuotaPerUnit), reserved)

	status, hdr, body = create("test-image-1", request)
	require.Equal(t, http.StatusAccepted, status, string(body))
	assert.Equal(t, location, hdr.Get("Location"))
	status, _, body = create("test-image-1", strings.Replace(request, "red teapot", "blue teapot", 1))
	assert.Equal(t, http.StatusConflict, status, string(body))
	status, _, body = create("", strings.Replace(request, `"n":2`, `"n":-1`, 1))
	assert.Equal(t, http.StatusBadRequest, status, string(body))
	status, _, body = call(http.MethodGet, location, otherToken.Key, "", "", nil)
	assert.Equal(t, http.StatusNotFound, status, string(body))
	assert.Empty(t, h.upstream.captured())

	ctx, cancel := context.WithCancel(t.Context())
	finished := controller.StartImageTaskWorkers(ctx)
	t.Cleanup(func() {
		cancel()
		<-finished
	})
	var taskResult []byte
	await := func(location, want string) {
		t.Helper()
		require.EventuallyWithT(t, func(c *assert.CollectT) {
			status, _, taskResult = call(http.MethodGet, location, relayTestToken, "", "", nil)
			assert.Equal(c, http.StatusOK, status, string(taskResult))
			assert.Equal(c, want, gjson.GetBytes(taskResult, "status").String(), string(taskResult))
		}, 8*time.Second, 50*time.Millisecond)
	}
	await(location, "completed")
	completedAt := gjson.GetBytes(taskResult, "completed_at").Int()
	expiresAt := gjson.GetBytes(taskResult, "expires_at").Int()
	assert.Equal(t, int64(12*time.Hour/time.Second), expiresAt-completedAt)
	imageURL, err := url.Parse(gjson.GetBytes(taskResult, "data.0.url").String())
	require.NoError(t, err)
	assert.Equal(t, h.gateway.URL, imageURL.Scheme+"://"+imageURL.Host)
	assert.Equal(t, location+"/content/0", imageURL.Path)
	require.NotEmpty(t, imageURL.Query().Get("access"))
	imagePath := imageURL.RequestURI()
	assert.Equal(t, 1, len(gjson.GetBytes(taskResult, "data").Array()))
	status, _, _ = call(http.MethodGet, location, "", "", "", nil)
	assert.Equal(t, http.StatusUnauthorized, status)
	status, _, _ = call(http.MethodGet, imageURL.Path, "", "", "", nil)
	assert.Equal(t, http.StatusUnauthorized, status)
	status, hdr, body = call(http.MethodGet, imagePath, "", "", "", nil)
	require.Equal(t, http.StatusOK, status)
	assert.Equal(t, "image/png", hdr.Get("Content-Type"))
	assert.Equal(t, "private, no-store", hdr.Get("Cache-Control"))
	assert.Equal(t, "no-referrer", hdr.Get("Referrer-Policy"))
	assert.Equal(t, sha256.Sum256(pngBytes.Bytes()), sha256.Sum256(body))
	status, hdr, body = call(http.MethodHead, imagePath, "", "", "", nil)
	require.Equal(t, http.StatusOK, status)
	assert.Equal(t, "image/png", hdr.Get("Content-Type"))
	assert.Empty(t, body)
	status, _, _ = call(http.MethodGet, imageURL.Path, otherToken.Key, "", "", nil)
	assert.Equal(t, http.StatusNotFound, status)
	for _, invalidURL := range []string{
		imageURL.Path + "?access=invalid",
		imagePath + "&access=duplicate",
		location + "/content/1?" + imageURL.RawQuery,
		path + "/task_00000000000000000000000000000000/content/0?" + imageURL.RawQuery,
	} {
		status, _, _ = call(http.MethodGet, invalidURL, "", "", "", nil)
		assert.Equal(t, http.StatusNotFound, status)
	}
	successQuota := 100_000_000 - int(0.1*common.QuotaPerUnit)
	balance, err := model.GetUserQuota(h.userID, true)
	require.NoError(t, err)
	assert.Equal(t, successQuota, balance)
	upstream := h.upstream.captured()
	require.Len(t, upstream, 1)
	assert.Equal(t, "/v1/images/generations", upstream[0].URL)
	assert.Equal(t, "Bearer fake-gpt-upstream-key", upstream[0].Header.Get("Authorization"))
	assert.EqualValues(t, 2, gjson.Get(upstream[0].Body, "n").Int())
	assert.True(t, gjson.Get(upstream[0].Body, "output_compression").Exists())

	status, hdr, body = create("test-image-failed", strings.Replace(request, "red teapot", "fail-this-task", 1))
	require.Equal(t, http.StatusAccepted, status, string(body))
	await(hdr.Get("Location"), "failed")
	assert.NotContains(t, string(taskResult), "private provider details")
	balance, err = model.GetUserQuota(h.userID, true)
	require.NoError(t, err)
	assert.Equal(t, successQuota, balance)
	token, err := model.GetTokenById(h.tokenID)
	require.NoError(t, err)
	assert.Equal(t, successQuota, token.RemainQuota)

	var edit bytes.Buffer
	form := multipart.NewWriter(&edit)
	require.NoError(t, form.WriteField("model", "gpt-image-2.5-sunburst"))
	require.NoError(t, form.WriteField("prompt", "paint the teapot blue"))
	part, err := form.CreateFormFile("image", "teapot.png")
	require.NoError(t, err)
	_, err = part.Write(pngBytes.Bytes())
	require.NoError(t, err)
	require.NoError(t, form.Close())
	status, hdr, body = call(http.MethodPost, path, relayTestToken, "", form.FormDataContentType(), &edit)
	require.Equal(t, http.StatusAccepted, status, string(body))
	await(hdr.Get("Location"), "completed")
	upstream = h.upstream.captured()
	require.Len(t, upstream, 3)
	assert.Equal(t, "/v1/images/edits", upstream[2].URL)
	mediaType, params, err := mime.ParseMediaType(upstream[2].Header.Get("Content-Type"))
	require.NoError(t, err)
	assert.Equal(t, "multipart/form-data", mediaType)
	editBody := multipart.NewReader(strings.NewReader(upstream[2].Body), params["boundary"])
	for {
		part, err := editBody.NextPart()
		require.NoError(t, err, "the upstream must receive the uploaded file")
		if part.FormName() == "image" {
			assert.Equal(t, "teapot.png", part.FileName())
			data, err := io.ReadAll(part)
			require.NoError(t, err)
			assert.Equal(t, sha256.Sum256(pngBytes.Bytes()), sha256.Sum256(data))
			break
		}
	}

	require.NoError(t, model.DB.Model(&model.Token{}).Where("id = ?", h.tokenID).
		Updates(map[string]any{"remain_quota": 0, "status": common.TokenStatusExhausted}).Error)
	status, _, _ = call(http.MethodGet, location, relayTestToken, "", "", nil)
	assert.Equal(t, http.StatusOK, status, "exhausted tokens can retrieve their completed tasks")
	status, _, _ = call(http.MethodHead, imageURL.Path, relayTestToken, "", "", nil)
	assert.Equal(t, http.StatusOK, status)
	status, _, _ = create("", request)
	assert.Equal(t, http.StatusUnauthorized, status, "exhausted tokens cannot submit new tasks")
	require.NoError(t, model.DB.Model(&model.Token{}).Where("id = ?", h.tokenID).
		Updates(map[string]any{"remain_quota": successQuota, "status": common.TokenStatusEnabled, "expired_time": time.Now().Add(-time.Minute).Unix()}).Error)
	status, _, _ = call(http.MethodGet, imageURL.Path, relayTestToken, "", "", nil)
	assert.Equal(t, http.StatusUnauthorized, status, "expired tokens cannot use the authenticated download")
	status, _, _ = call(http.MethodGet, imagePath, "", "", "", nil)
	assert.Equal(t, http.StatusOK, status, "the signed download works independently of the API token")

	var expired map[string]any
	taskID := strings.TrimPrefix(location, path+"/")
	task, err := model.FindImageTask(t.Context(), h.userID, taskID)
	require.NoError(t, err)
	require.NoError(t, task.GetData(&expired))
	expired["expires_at"] = time.Now().Add(-time.Minute).Unix()
	task.SetData(expired)
	require.NoError(t, model.DB.Model(task).Update("data", task.Data).Error)
	status, _, _ = call(http.MethodGet, imagePath, "", "", "", nil)
	assert.Equal(t, http.StatusGone, status, "the signed URL expires with its image")
}

func TestImageTaskProtocolPollsAnotherPlugin(t *testing.T) {
	h := newRelayHarness(t)
	require.NoError(t, model.DB.AutoMigrate(&model.ImageJob{}))
	t.Setenv("IMAGE_TASK_DATA_DIR", t.TempDir())
	t.Setenv("IMAGE_TASK_WORKERS", "1")
	registerRelayPlugin(t, `
export const meta = {apiVersion: 1, key: "vendor-image-test", name: "Vendor image", version: "1.0.0", author: {name: "Test"}, models: ["`+relayTestModel+`"], fetchMode: "per_task", protocols: ["image_tasks"]};
export const protocols = {image_tasks: {
  decodeRequest(ctx) {return {kind: "submit", model: ctx.model, requestBody: ctx.body.value};},
  render(_ctx, task) {return {data: task.data.data};},
}};
export function buildSubmitRequest(ctx) {return {url: ctx.baseUrl + "/create-image", body: ctx.requestBody};}
export function parseSubmitResponse(_ctx, reply) {return {taskId: reply.body.id};}
export function buildQueryRequest(ctx) {return {url: ctx.baseUrl + "/image-result/" + ctx.taskId, method: "GET"};}
export function parseTaskResult(_ctx, body) {return {status: body.status};}
`)
	h.install(t, h.pluginChannel("vendor-image-test", "example-upstream-key"))
	var pngBytes bytes.Buffer
	require.NoError(t, png.Encode(&pngBytes, image.NewRGBA(image.Rect(0, 0, 1, 1))))
	h.upstream.respond = func(w http.ResponseWriter, _ int, req capturedRequest) {
		w.Header().Set("Content-Type", "application/json")
		switch req.URL {
		case "/create-image":
			w.WriteHeader(http.StatusAccepted)
			_, _ = io.WriteString(w, `{"id":"vendor-job-1"}`)
		case "/image-result/vendor-job-1":
			_, _ = fmt.Fprintf(w, `{"status":"SUCCESS","data":[{"b64_json":%q}]}`, base64.StdEncoding.EncodeToString(pngBytes.Bytes()))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}
	response := h.post(t, "/v1/images/tasks", fmt.Sprintf(`{"model":%q,"prompt":"blue square"}`, relayTestModel))
	require.Equal(t, http.StatusAccepted, response.status, response.body)
	assert.Empty(t, h.upstream.captured())
	location := response.header.Get("Location")
	ctx, cancel := context.WithCancel(t.Context())
	finished := controller.StartImageTaskWorkers(ctx)
	t.Cleanup(func() {
		cancel()
		<-finished
	})
	require.EventuallyWithT(t, func(c *assert.CollectT) {
		upstream := h.upstream.captured()
		if !assert.Len(c, upstream, 2) {
			return
		}
		assert.Equal(c, "/create-image", upstream[0].URL)
		assert.Equal(c, "/image-result/vendor-job-1", upstream[1].URL)
		task, err := model.FindImageTask(t.Context(), h.userID, strings.TrimPrefix(location, "/v1/images/tasks/"))
		if assert.NoError(c, err) {
			assert.Equal(c, model.TaskStatus(model.TaskStatusSuccess), task.Status)
		}
	}, 8*time.Second, 50*time.Millisecond)
}
