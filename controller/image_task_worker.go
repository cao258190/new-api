package controller

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/relay"
	taskjsplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/requestplugin"
	kitdto "github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var imageTaskWake = make(chan struct{}, 1)

func wakeImageTaskWorker() {
	select {
	case imageTaskWake <- struct{}{}:
	default:
	}
}

// StartImageTaskWorkers runs on each gateway with access to the shared task
// volume. Database leases arbitrate between the workers and gateway nodes.
func StartImageTaskWorkers(ctx context.Context) <-chan struct{} {
	done := make(chan struct{})
	workerCount := min(8, max(1, common.GetEnvOrDefault("IMAGE_TASK_WORKERS", 2)))
	var workers sync.WaitGroup
	for i := range workerCount {
		workers.Go(func() {
			tick := time.NewTicker(time.Second)
			defer tick.Stop()
			submitTimeout := time.Duration(constant.TaskPluginProtocolTimeoutSeconds) * time.Second
			if submitTimeout <= 0 {
				submitTimeout = 10 * time.Minute
			}
			nextCleanup := time.Time{}
			for ctx.Err() == nil {
				now := time.Now()
				if i == 0 && now.After(nextCleanup) {
					cleanExpiredImageTasks(ctx, now.Unix())
					nextCleanup = now.Add(time.Minute)
				}
				job, err := model.ClaimImageJob(ctx, now.Unix(), submitTimeout+30*time.Second)
				if err == nil && job != nil {
					runCtx, cancel := context.WithTimeout(ctx, submitTimeout)
					runImageTask(runCtx, job)
					cancel()
					continue
				}
				if err != nil && ctx.Err() == nil {
					logger.LogWarn(ctx, common.LogText("could not claim an image task: %v", err))
				}
				select {
				case <-ctx.Done():
				case <-imageTaskWake:
				case <-tick.C:
				}
			}
		})
	}
	go func() {
		workers.Wait()
		close(done)
	}()
	return done
}

// imageTaskChannelDigest covers fields needed to execute the prepared request.
// Changes to channel metrics and key refreshes do not invalidate a job.
func imageTaskChannelDigest(ch *model.Channel) string {
	data, _ := common.Marshal([]any{ch.Type, ch.CreatedTime, ch.GetBaseURL(), ch.ModelMapping,
		ch.Setting, ch.OtherSettings, ch.ParamOverride, ch.HeaderOverride, ch.OpenAIOrganization, ch.Other})
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

func imageTaskChannelKeyDigest(key string) string {
	if credential, ok := jsplugin.ParseCredential(key); ok {
		key = credential.AccountID
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(key)))
}

func runImageTask(ctx context.Context, job *model.ImageJob) {
	task, err := model.FindImageTask(ctx, job.UserID, job.PublicID)
	if err != nil {
		return
	}
	now := time.Now().Unix()
	var input imageTaskInput
	dir := imageTaskDirectory(job.PublicID)
	body, readErr := os.ReadFile(filepath.Join(dir, "input.json"))
	if dir != "" && readErr == nil {
		readErr = common.Unmarshal(body, &input)
	}
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request, _ = http.NewRequestWithContext(ctx, http.MethodPost, imageTaskPath, http.NoBody)
	if task.PrivateData.Execution != nil {
		c.Set(common.RequestIdKey, task.PrivateData.Execution.RequestID)
	}
	c.Set("token_name", input.TokenName)
	c.Set("username", input.UserName)
	info, _ := relaycommon.GenRelayInfo(c, types.RelayFormatTask, nil, nil)
	info.ChannelMeta = &relaycommon.ChannelMeta{ChannelId: task.ChannelId}
	info.UserId, info.TokenId, info.UsingGroup = task.UserId, task.PrivateData.TokenId, task.Group
	info.OriginModelName, info.UpstreamModelName = task.Properties.OriginModelName, task.Properties.UpstreamModelName
	info.Action, info.PublicTaskID = task.Action, task.TaskID
	info.UserSetting, info.QuotaClamp = input.UserSetting, input.QuotaClamp
	info.PriceData.Quota = task.Quota
	if bc := task.PrivateData.BillingContext; bc != nil {
		info.PriceData.ModelPrice, info.PriceData.ModelRatio = bc.ModelPrice, bc.ModelRatio
		info.PriceData.GroupRatioInfo.GroupRatio = bc.GroupRatio
		info.TieredBillingSnapshot = bc.TieredSnapshot
		for key, ratio := range bc.OtherRatios {
			info.PriceData.AddOtherRatio(key, ratio)
		}
	}
	fail := func(reason, stage string) {
		logger.LogWarn(ctx, common.LogText("image task %s failed at %s", task.TaskID, stage))
		task.Status, task.FailReason, task.Data = model.TaskStatusFailure, reason, nil
		commitImageTask(c, job, task, info, model.ImageJobDone, 0, 0)
	}
	defer func() {
		if recover() != nil {
			fail("Task failed", "worker panic")
		}
	}()
	if job.Deadline <= now {
		fail("Task timed out", "deadline")
		return
	}
	if job.State == model.ImageJobSending {
		// The previous process may have sent the request. Sending again
		// could charge twice when the vendor has no idempotent submission.
		fail("Task failed", "interrupted submission")
		return
	}
	if dir == "" || readErr != nil || input.Submission == nil {
		fail("Task failed", "read request spool")
		return
	}
	generation := jsplugin.DefaultRegistry.Generation()
	plugin, ok := generation.Get(input.PluginKey)
	if !ok || fmt.Sprintf("%x", plugin.SourceDigest) != input.PluginDigest {
		fail("Task failed", "plugin implementation changed")
		return
	}
	protocol, _ := jsplugin.HostProtocol(jsplugin.ProtocolImageTasks)
	pinned := jsplugin.PinnedEndpoint{
		Generation: generation, Plugin: plugin, Protocol: jsplugin.ProtocolImageTasks,
		Operation: protocol.Operations[0], Model: info.OriginModelName,
	}
	c.Set(jsplugin.ContextKeyPinnedEndpoint, pinned)
	c.Set(jsplugin.ContextKeyPinnedPlugin, jsplugin.PinnedPlugin{Generation: generation, Plugin: plugin})
	c.Set("resolved_task_model", pinned.Model)
	c.Set("expected_task_plugin_key", input.PluginKey)
	for name, value := range input.Submission.Headers {
		c.Request.Header.Set(name, value)
	}
	c.Request.Header.Del("Idempotency-Key")
	ch, err := model.GetChannelById(task.ChannelId, true)
	if err != nil || ch.Status != common.ChannelStatusEnabled || imageTaskChannelDigest(ch) != input.ChannelDigest {
		fail("Task failed", "channel changed or is unavailable")
		return
	}
	if apiErr := middleware.SetupContextForSelectedChannel(c, ch, pinned.Model); apiErr != nil {
		fail("Task failed", "channel initialization")
		return
	}
	keys := []string{ch.Key}
	if ch.ChannelInfo.IsMultiKey {
		keys = ch.GetKeys()
	}
	keyFound := false
	for index, key := range keys {
		if status := ch.ChannelInfo.MultiKeyStatusList[index]; status != 0 && status != common.ChannelStatusEnabled {
			continue
		}
		if imageTaskChannelKeyDigest(key) == input.KeyDigest {
			common.SetContextKey(c, constant.ContextKeyChannelKey, key)
			common.SetContextKey(c, constant.ContextKeyChannelMultiKeyIndex, index)
			keyFound = true
			break
		}
	}
	if !keyFound {
		fail("Task failed", "channel key changed or is unavailable")
		return
	}
	info.InitChannelMeta(c)
	info.OriginModelName, info.UpstreamModelName = task.Properties.OriginModelName, task.Properties.UpstreamModelName
	info.RequestPluginHeaders = input.HeaderEffects
	adaptor := taskjsplugin.New(plugin)
	adaptor.Init(info)
	actual := task.Quota
	var terminal *relaycommon.TaskInfo
	if job.State == model.ImageJobQueued {
		if err := adaptor.RestoreSubmission(c, info, input.Submission); err != nil {
			fail("Task failed", "restore submit request")
			return
		}
		requestBody, err := os.Open(filepath.Join(dir, "request.bin"))
		if err != nil {
			fail("Task failed", "read submit body")
			return
		}
		defer requestBody.Close()
		stat, err := requestBody.Stat()
		if err != nil {
			fail("Task failed", "read submit body length")
			return
		}
		if err := model.SetImageJobSending(ctx, job, task); err != nil {
			return
		}
		result, taskErr := relay.SendDeferredImageTask(c, info, adaptor, imageTaskSpoolBody{
			Reader: requestBody, path: requestBody.Name(), size: stat.Size(),
		})
		if taskErr != nil {
			fail("Upstream request failed", taskErr.Code)
			return
		}
		task.PrivateData.UpstreamTaskID, task.PrivateData.PluginState = result.UpstreamTaskID, result.PluginState
		task.Data, terminal = result.TaskData, result.Immediate
		if terminal == nil || (terminal.Status != model.TaskStatusSuccess && terminal.Status != model.TaskStatusFailure) {
			if result.UpstreamTaskID == "" || adaptor.FetchMode() == "none" {
				fail("Generation failed", "missing upstream task ID or a terminal result")
				return
			}
			commitImageTask(c, job, task, info, model.ImageJobPolling, time.Now().Unix()+2, task.Quota)
			return
		}
		actual = result.Quota
	} else {
		result, data, pollErr := adaptor.PollImageTask(ctx, task, imageTaskByteLimit())
		if pollErr != nil || result == nil || result.Status == "" || result.Status == model.TaskStatusUnknown {
			task.PrivateData.PollFailures++
			if task.PrivateData.PollFailures >= max(1, constant.TaskPollMaxFailures) {
				fail("Upstream request failed", "poll retry limit")
				return
			}
			delay := 2 << min(task.PrivateData.PollFailures, 4)
			commitImageTask(c, job, task, info, model.ImageJobPolling, time.Now().Unix()+int64(delay), task.Quota)
			return
		}
		if len(result.PluginState) > 0 {
			task.PrivateData.PluginState = result.PluginState
		}
		if result.Status != model.TaskStatusSuccess && result.Status != model.TaskStatusFailure {
			task.PrivateData.PollFailures = 0
			commitImageTask(c, job, task, info, model.ImageJobPolling, time.Now().Unix()+2, task.Quota)
			return
		}
		terminal = result
		task.Data = data
		if snap := info.TieredBillingSnapshot; snap != nil && len(terminal.UsageFacts) > 0 {
			if settled, facts, err := service.EvaluateTaskCompletionUsage(snap, terminal.UsageFacts); err == nil {
				actual = settled.ActualQuotaAfterGroup
				snap.UsageFacts, snap.EstimatedTier = facts, settled.MatchedTier
				if info.QuotaClamp == nil {
					info.QuotaClamp = settled.Clamp
				}
			}
		}
	}
	if terminal.Status != model.TaskStatusSuccess {
		fail("Generation failed", "upstream terminal status")
		return
	}
	task.Status, task.Progress, task.FinishTime = model.TaskStatusSuccess, "100%", time.Now().Unix()
	task.PrivateData.ResultURL = imageTaskPath + "/" + task.TaskID + "/content/0"
	input.Submission.Protocol.Headers = input.Submission.Headers
	if err := renderImageTaskFiles(ctx, plugin, input.Submission.Protocol, job, task); err != nil {
		fail("Generation failed", "render or store images")
		return
	}
	commitImageTask(c, job, task, info, model.ImageJobDone, 0, actual)
}

type imageTaskSpoolBody struct {
	io.Reader
	path string
	size int64
}

func (b imageTaskSpoolBody) Size() int64                       { return b.size }
func (b imageTaskSpoolBody) NewReader() (io.ReadCloser, error) { return os.Open(b.path) }

func renderImageTaskFiles(ctx context.Context, plugin *jsplugin.LoadedPlugin, request jsplugin.ProtocolRequestContext, job *model.ImageJob, task *model.Task) error {
	view, err := service.BuildTaskPluginView(task)
	if err != nil {
		return err
	}
	value, err := taskPluginProtocolJSONValue(view)
	if err != nil {
		return err
	}
	result, err := plugin.Engine.CallPathWithAdmissionTimeout(ctx, jsplugin.DefaultCallTimeout, "protocols",
		[]string{jsplugin.ProtocolImageTasks, "render"}, request.JSValueFor(plugin.Meta), value)
	if err != nil {
		return err
	}
	payload, _ := result.(map[string]any)
	images, _ := payload["data"].([]any)
	if len(images) == 0 || len(images) > kitdto.MaxImageN {
		return errors.New("invalid image data")
	}
	expiresAt := time.Unix(task.FinishTime, 0).Add(12 * time.Hour).Unix()
	stored := imageTaskStoredResult{ExpiresAt: expiresAt, Lease: job.LeaseOwner, Images: make([]imageTaskArtifact, 0, len(images))}
	budget := imageTaskByteLimit()
	for _, image := range images {
		entry, _ := image.(map[string]any)
		encoded, _ := entry["b64_json"].(string)
		url, _ := entry["url"].(string)
		if encoded == "" && url == "" {
			return errors.New("image entry has no content")
		}
		mediaType, size, err := storeImageTaskArtifact(ctx, task.TaskID, job.LeaseOwner, len(stored.Images), encoded, url, budget)
		if err != nil {
			return err
		}
		revisedPrompt, _ := entry["revised_prompt"].(string)
		if len(revisedPrompt) > 16<<10 {
			revisedPrompt = ""
		}
		stored.Images = append(stored.Images, imageTaskArtifact{MediaType: mediaType, RevisedPrompt: revisedPrompt})
		budget -= size
	}
	job.DeleteAfter = expiresAt
	task.Data, err = common.Marshal(stored)
	return err
}

func commitImageTask(c *gin.Context, job *model.ImageJob, task *model.Task, info *relaycommon.RelayInfo, state string, next int64, actual int) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 10*time.Second)
	defer cancel()
	if state == model.ImageJobDone && task.Status == model.TaskStatusFailure {
		task.Progress, task.FinishTime = "100%", time.Now().Unix()
		task.PrivateData.ResultURL, task.PrivateData.PluginState = "", nil
		job.DeleteAfter = time.Now().Unix()
	}
	committed, err := model.CommitImageJob(ctx, job, task, state, next, actual)
	if err != nil {
		logger.LogError(ctx, common.LogText("could not commit image task %s: %v", task.TaskID, err))
		return
	}
	if !committed || state != model.ImageJobDone {
		return
	}
	discardImageTaskInput(task.TaskID)
	// Keep the free images that were stored; a failure keeps none.
	storedImages := 0
	if task.Status == model.TaskStatusSuccess {
		var stored imageTaskStoredResult
		if common.Unmarshal(task.Data, &stored) == nil {
			storedImages = len(stored.Images)
		}
	}
	service.FinalizeImageStudioTaskQuota(task, storedImages)
	if task.Status == model.TaskStatusSuccess {
		info.PriceData.Quota = task.Quota
		service.LogTaskConsumption(c, info, task)
	}
	requestplugin.ReportTask(task)
}

func cleanExpiredImageTasks(ctx context.Context, now int64) {
	for range 16 {
		job, err := model.ExpiredImageJob(ctx, now)
		if err != nil {
			if !errors.Is(err, gorm.ErrRecordNotFound) && ctx.Err() == nil {
				logger.LogWarn(ctx, common.LogText("could not look up expired image tasks: %v", err))
			}
			return
		}
		dir := imageTaskDirectory(job.PublicID)
		if dir != "" {
			if err := os.RemoveAll(dir); err != nil {
				logger.LogWarn(ctx, common.LogText("could not remove expired image task files"))
				return
			}
		}
		if err := model.MarkImageJobFilesDeleted(ctx, job.ID); err != nil {
			logger.LogWarn(ctx, common.LogText("could not mark expired image task files deleted: %v", err))
			return
		}
	}
}
