package controller

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/pkg/requestpatch"
	"github.com/QuantumNous/new-api/relay"
	taskjsplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/requestplugin"
	kitdto "github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const imageTaskPath = "/v1/images/tasks"

type imageTaskRequestID struct {
	key, hash string
}

// CheckImageTaskReplay handles a retry before channel selection, including
// when the channel that accepted its original request is now unavailable.
func CheckImageTaskReplay(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	key := strings.TrimSpace(c.GetHeader("Idempotency-Key"))
	if key == "" {
		c.Next()
		return
	}
	if len(key) > 255 {
		respondPluginProtocolError(c, http.StatusBadRequest, "invalid_idempotency_key", "Idempotency-Key exceeds 255 bytes")
		c.Abort()
		return
	}
	storage, err := common.GetBodyStorage(c)
	if err != nil {
		status := http.StatusBadRequest
		if common.IsRequestBodyTooLargeError(err) {
			status = http.StatusRequestEntityTooLarge
		}
		respondPluginProtocolError(c, status, "read_request_body_failed", "Failed to read image task request")
		c.Abort()
		return
	}
	reader, err := storage.NewReader()
	if err != nil {
		respondPluginProtocolError(c, http.StatusInternalServerError, "task_body_unavailable", "Failed to read image task request")
		c.Abort()
		return
	}
	defer reader.Close()
	h := sha256.New()
	_, _ = io.WriteString(h, c.GetHeader("Content-Type")+"\x00")
	_, err = io.Copy(h, reader)
	if err != nil {
		respondPluginProtocolError(c, http.StatusInternalServerError, "task_body_unavailable", "Failed to read image task request")
		c.Abort()
		return
	}
	id := imageTaskRequestID{key: fmt.Sprintf("%x", sha256.Sum256([]byte(key))), hash: fmt.Sprintf("%x", h.Sum(nil))}
	userID := common.GetContextKeyInt(c, constant.ContextKeyUserId)
	job, err := model.FindImageJobByIdempotency(c.Request.Context(), userID, id.key, id.hash)
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		c.Set("image_task_request_id", id)
		c.Next()
	case errors.Is(err, model.ErrImageTaskConflict):
		c.Abort()
		respondPluginProtocolError(c, http.StatusConflict, "idempotency_conflict", err.Error())
	case err != nil:
		c.Abort()
		respondPluginProtocolError(c, http.StatusInternalServerError, "task_lookup_failed", "Failed to look up image task")
	default:
		c.Abort()
		writeImageTask(c, http.StatusAccepted, job.PublicID)
	}
}

func RequireImageTaskPlugin(c *gin.Context) {
	pinned, _ := common.GetContextKeyType[jsplugin.PinnedEndpoint](c, jsplugin.ContextKeyPinnedEndpoint)
	if pinned.Protocol != jsplugin.ProtocolImageTasks {
		c.Abort()
		respondPluginProtocolError(c, http.StatusBadRequest, "image_task_model_unsupported", "No image task plugin supports this model")
		return
	}
	c.Next()
}

type imageTaskInput struct {
	PluginKey, PluginDigest, ChannelDigest, KeyDigest string
	Submission                                        *taskjsplugin.DeferredSubmission
	UserSetting                                       kitdto.UserSetting
	HeaderEffects                                     []requestpatch.Effect
	QuotaClamp                                        *common.QuotaClamp
	TokenName                                         string
	UserName                                          string
}

// CreateImageTask completes decoding, channel selection and the quota
// reservation before publishing the gateway task ID.
func CreateImageTask(c *gin.Context) {
	pinned, _ := common.GetContextKeyType[jsplugin.PinnedEndpoint](c, jsplugin.ContextKeyPinnedEndpoint)
	request, _ := common.GetContextKeyType[jsplugin.ProtocolRequestContext](c, jsplugin.ContextKeyProtocolRequest)
	if request.Stream {
		respondPluginProtocolError(c, http.StatusBadRequest, "image_task_stream_unsupported", "Image tasks are retrieved by task ID; set stream to false")
		return
	}
	info, err := relaycommon.GenRelayInfo(c, types.RelayFormatTask, nil, nil)
	if err != nil || pinned.Plugin == nil {
		respondPluginProtocolError(c, http.StatusInternalServerError, "task_protocol_error", "Failed to initialize image task")
		return
	}
	if info.IsPlayground && info.UsingGroup == service.ImageStudioFreeImageGroup {
		info.IsImageStudioFree = true
	}
	// A free image reservation moves to the task once the job is published.
	// Every other outcome returns the reserved images to the daily quota.
	published := false
	defer func() {
		if !published && info.ImageStudioQuotaReservation != nil {
			_ = service.ReleaseImageStudioFreeImages(info.ImageStudioQuotaReservation)
			info.ImageStudioQuotaReservation = nil
		}
	}()
	info.OriginModelName, info.Action, info.IsStream = pinned.Model, c.GetString("task_action"), false
	changed, ingressSteps, ingressRecord, ingressErr := requestplugin.SubmitIngress(c, types.RelayFormatOpenAIImage, pinned.Model)
	info.SetRequestPluginIngress(ingressSteps, ingressRecord)
	if ingressErr != nil {
		service.RecordRelayErrorLog(c, 0, ingressErr, info)
		respondTaskPluginImageError(c, requestplugin.TaskError(ingressErr))
		return
	}
	if changed {
		if taskErr := middleware.RefreshTaskPluginRequest(c); taskErr != nil {
			respondTaskPluginImageError(c, taskErr)
			return
		}
	}
	prepared, taskErr := relay.RelayTaskSubmit(c, info)
	if taskErr != nil {
		respondTaskPluginImageError(c, taskErr)
		return
	}
	if prepared.Deferred == nil {
		respondPluginProtocolError(c, http.StatusInternalServerError, "task_prepare_failed", "Failed to prepare image task")
		return
	}
	ch, err := model.GetChannelById(info.ChannelId, true)
	if err != nil || ch.Status != common.ChannelStatusEnabled || ch.GetBaseURL() != info.ChannelBaseUrl {
		respondPluginProtocolError(c, http.StatusServiceUnavailable, "image_task_channel_unavailable", "Image task channel is temporarily unavailable")
		return
	}
	task := model.InitTask(model.ImageTaskPlatform, info)
	task.Action, task.Status, task.Quota = info.Action, model.TaskStatusQueued, prepared.Quota
	task.PrivateData.Key = ""
	task.PrivateData.Execution = service.TaskExecutionSnapshotFromContext(c)
	task.PrivateData.TokenId = info.TokenId
	task.PrivateData.NodeName = common.NodeName
	task.PrivateData.BillingContext = &model.TaskBillingContext{
		ModelPrice: info.PriceData.ModelPrice, GroupRatio: info.PriceData.GroupRatioInfo.GroupRatio,
		ModelRatio: info.PriceData.ModelRatio, OtherRatios: info.PriceData.OtherRatios(),
		OriginModelName: info.OriginModelName, PerCallBilling: info.PriceData.UsePrice,
		TieredSnapshot: info.TieredBillingSnapshot,
	}
	task.PrivateData.RequestPlugins = requestplugin.TaskReport(c, info)
	task.PrivateData.ImageStudioQuotaReservation = info.ImageStudioQuotaReservation
	id, _ := common.GetContextKeyType[imageTaskRequestID](c, "image_task_request_id")
	if id.key == "" {
		id.key = fmt.Sprintf("%x", sha256.Sum256([]byte(task.TaskID+"\x00")))
	}
	now := time.Now()
	job := &model.ImageJob{PublicID: task.TaskID, UserID: task.UserId, DedupeKey: id.key, RequestHash: id.hash,
		State: model.ImageJobQueued, RunAfter: now.Unix(), Deadline: now.Add(30 * time.Minute).Unix()}
	input := imageTaskInput{
		PluginKey: pinned.Plugin.Meta.Key, PluginDigest: fmt.Sprintf("%x", pinned.Plugin.SourceDigest),
		ChannelDigest: imageTaskChannelDigest(ch), KeyDigest: imageTaskChannelKeyDigest(info.ApiKey),
		Submission: prepared.Deferred, UserSetting: info.UserSetting, HeaderEffects: info.RequestPluginHeaders,
		QuotaClamp: info.QuotaClamp, TokenName: c.GetString("token_name"), UserName: c.GetString("username"),
	}
	if err := saveImageTaskInput(task.TaskID, input, prepared.DeferredBody); err != nil {
		if errors.Is(err, common.ErrRequestBodyTooLarge) {
			respondPluginProtocolError(c, http.StatusRequestEntityTooLarge, "image_task_request_too_large", "Image task request is too large")
			return
		}
		logger.LogError(c, common.LogText("could not store image task %s input", task.TaskID))
		respondPluginProtocolError(c, http.StatusServiceUnavailable, "task_storage_unavailable", "Image task storage is temporarily unavailable")
		return
	}
	inserted, err := model.EnqueueImageJob(c.Request.Context(), job, task, info.UserSetting.BillingPreference)
	switch {
	case errors.Is(err, model.ErrImageTaskConflict), errors.Is(err, model.ErrImageTaskQuota), errors.Is(err, model.ErrImageTaskBatch):
		discardImageTaskInput(task.TaskID)
		switch {
		case errors.Is(err, model.ErrImageTaskConflict):
			respondPluginProtocolError(c, http.StatusConflict, "idempotency_conflict", err.Error())
		case errors.Is(err, model.ErrImageTaskQuota):
			respondPluginProtocolError(c, http.StatusForbidden, "insufficient_quota", err.Error())
		default:
			respondPluginProtocolError(c, http.StatusServiceUnavailable, "image_task_unavailable", err.Error())
		}
		return
	case err != nil:
		// A connection can fail while receiving a successful COMMIT. Keep
		// the spool until cleanup can confirm no record owns it, and keep the
		// free reservation, which a committed task would still settle.
		published = true
		logger.LogError(c, common.LogText("could not commit image task %s", task.TaskID))
		respondPluginProtocolError(c, http.StatusInternalServerError, "task_insert_failed", "Failed to persist image task")
		return
	case !inserted:
		discardImageTaskInput(task.TaskID)
	default:
		published = true
		requestplugin.TaskCreated(c)
		wakeImageTaskWorker()
	}
	writeImageTask(c, http.StatusAccepted, job.PublicID)
}

func RetrieveImageTask(c *gin.Context) {
	writeImageTask(c, http.StatusOK, c.Param("task_id"))
}

type imageTaskArtifact struct {
	MediaType     string `json:"media_type"`
	RevisedPrompt string `json:"revised_prompt,omitempty"`
}

type imageTaskStoredResult struct {
	Lease     string              `json:"lease"`
	ExpiresAt int64               `json:"expires_at"`
	Images    []imageTaskArtifact `json:"images"`
}

// projectImageTaskArtifacts shares the host's stored image links between the
// task API and the dashboard. An expired image never gets a download link.
func projectImageTaskArtifacts(task *model.Task, now int64) (imageTaskStoredResult, []taskArtifactResponse, error) {
	var result imageTaskStoredResult
	if task.Status != model.TaskStatusSuccess || !task.ResultRetrievable() {
		return result, []taskArtifactResponse{}, nil
	}
	if err := common.Unmarshal(task.Data, &result); err != nil {
		return result, nil, err
	}
	if result.ExpiresAt <= now {
		return result, []taskArtifactResponse{}, nil
	}
	if !imageTaskIDValid(task.TaskID) || len(result.Images) > kitdto.MaxImageN {
		return result, nil, errors.New("invalid stored image result")
	}
	contentBase := strings.TrimSpace(system_setting.TaskPublicAddress)
	if service.ValidateTaskArtifactBaseURL(contentBase) != nil {
		contentBase = ""
	}
	contentPath := strings.TrimRight(contentBase, "/") + imageTaskPath + "/" + task.TaskID + "/content/"
	items := make([]taskArtifactResponse, len(result.Images))
	for i, image := range result.Images {
		index := strconv.Itoa(i)
		access, err := service.IssueTaskArtifactAccess(task.TaskID, service.ImageTaskArtifactKeyPrefix+index)
		if err != nil {
			return result, nil, err
		}
		items[i] = taskArtifactResponse{
			Key:        "image-" + strconv.Itoa(i+1),
			Type:       "image",
			MimeType:   image.MediaType,
			ContentURL: contentPath + index + "?" + service.TaskArtifactAccessQueryParameter + "=" + access,
		}
	}
	return result, items, nil
}

func loadOwnedImageTask(c *gin.Context, id string) *model.Task {
	c.Header("Cache-Control", "private, no-store")
	if !imageTaskIDValid(id) {
		respondPluginProtocolError(c, http.StatusNotFound, "task_not_found", "Image task not found")
		return nil
	}
	task, err := model.FindImageTask(c.Request.Context(), common.GetContextKeyInt(c, constant.ContextKeyUserId), id)
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		respondPluginProtocolError(c, http.StatusNotFound, "task_not_found", "Image task not found")
	case err != nil:
		respondPluginProtocolError(c, http.StatusInternalServerError, "task_lookup_failed", "Failed to look up image task")
	default:
		return task
	}
	return nil
}

func writeImageTask(c *gin.Context, status int, id string) {
	task := loadOwnedImageTask(c, id)
	if task == nil {
		return
	}
	pollURL := imageTaskPath + "/" + id
	if status == http.StatusAccepted {
		c.Header("Location", pollURL)
	}
	body := gin.H{"id": id, "object": "image.task", "model": task.Properties.OriginModelName,
		"status": task.Status.ToVideoStatus(), "created_at": task.CreatedAt, "poll_url": pollURL}
	switch task.Status {
	case model.TaskStatusSuccess:
		now := time.Now().Unix()
		result, artifacts, err := projectImageTaskArtifacts(task, now)
		if err != nil {
			respondPluginProtocolError(c, http.StatusInternalServerError, "task_result_unavailable", "Image task result is unavailable")
			return
		}
		body["expires_at"] = result.ExpiresAt
		if result.ExpiresAt <= now {
			body["status"] = "expired"
			break
		}
		images := make([]gin.H, len(artifacts))
		for i, artifact := range artifacts {
			entry := gin.H{"url": artifact.ContentURL, "media_type": artifact.MimeType}
			if revised := result.Images[i].RevisedPrompt; revised != "" {
				entry["revised_prompt"] = revised
			}
			images[i] = entry
		}
		body["data"] = images
		body["completed_at"] = task.FinishTime
	case model.TaskStatusFailure:
		body["error"] = gin.H{"code": "image_task_failed", "message": task.FailReason}
	default:
		c.Header("Retry-After", "2")
	}
	c.JSON(status, body)
}

func ImageTaskContent(c *gin.Context) {
	id := c.Param("task_id")
	var task *model.Task
	if middleware.IsTaskArtifactAccess(c) {
		if !imageTaskIDValid(id) {
			writeTaskArtifactError(c, http.StatusNotFound, "image_not_found", "Image task content not found")
			return
		}
		var exists bool
		var err error
		task, exists, err = getTaskForArtifactRequest(c, id)
		if err != nil || !exists || task == nil || task.Platform != model.ImageTaskPlatform {
			writeTaskArtifactError(c, http.StatusNotFound, "image_not_found", "Image task content not found")
			return
		}
	} else {
		task = loadOwnedImageTask(c, id)
		if task == nil {
			return
		}
	}
	var result imageTaskStoredResult
	index, err := strconv.Atoi(c.Param("index"))
	if task.Status != model.TaskStatusSuccess || err != nil || index < 0 ||
		common.Unmarshal(task.Data, &result) != nil || index >= len(result.Images) {
		respondPluginProtocolError(c, http.StatusNotFound, "image_not_found", "Image task content not found")
		return
	}
	if result.ExpiresAt <= time.Now().Unix() {
		respondPluginProtocolError(c, http.StatusGone, "image_expired", "Image task content has expired")
		return
	}
	path := imageTaskResultPath(task.TaskID, result.Lease, index)
	file, err := os.Open(path)
	if err != nil {
		respondPluginProtocolError(c, http.StatusServiceUnavailable, "image_unavailable", "Image task content is temporarily unavailable")
		return
	}
	defer file.Close()
	c.Header("Content-Type", result.Images[index].MediaType)
	c.Header("X-Content-Type-Options", "nosniff")
	http.ServeContent(c.Writer, c.Request, "", time.Time{}, file)
}
