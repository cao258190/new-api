package jsplugin

import (
	"context"
	"errors"
	"io"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	pluginruntime "github.com/QuantumNous/new-api/pkg/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/relayconvert/kitutil"
	"github.com/gin-gonic/gin"
)

func (a *TaskAdaptor) taskPollContext() context.Context {
	if a.pollContext != nil {
		return a.pollContext
	}
	return context.Background()
}

// DeferredSubmission preserves the inputs to a task plugin's request builder.
// It deliberately omits the descriptor, which may contain expiring credentials.
// The bytes and multipart boundary actually sent are fixed at admission.
type DeferredSubmission struct {
	Request     pluginruntime.RouteRequestContext
	RequestBody any
	OrderedBody string
	Headers     map[string]string
	Files       []map[string]any
	ContentType string
	Protocol    pluginruntime.ProtocolRequestContext
}

func (a *TaskAdaptor) DeferSubmission(c *gin.Context) *DeferredSubmission {
	request, _ := common.GetContextKeyType[pluginruntime.ProtocolRequestContext](c, pluginruntime.ContextKeyProtocolRequest)
	if effective, ok := common.GetContextKeyType[pluginruntime.ProtocolRequestContext](c, pluginruntime.ContextKeyEffectiveImageRequest); ok {
		request = effective
	}
	request.Headers = a.requestHeaders
	return &DeferredSubmission{
		Request: *a.routeRequest, RequestBody: a.routeRequest.RequestBody,
		OrderedBody: string(a.requestBodyText), ContentType: a.multipartContentType,
		Headers: a.requestHeaders, Files: a.files, Protocol: request,
	}
}

// RestoreSubmission regenerates the upstream address and headers with current
// credentials while keeping the request body that was validated and priced.
func (a *TaskAdaptor) RestoreSubmission(c *gin.Context, info *relaycommon.RelayInfo, saved *DeferredSubmission) error {
	a.Init(info)
	a.deferred = true
	a.routeRequest = &saved.Request
	a.routeRequest.RequestBody = saved.RequestBody
	a.requestBodyText = []byte(saved.OrderedBody)
	a.requestHeaders, a.files = saved.Headers, saved.Files
	a.multipartContentType = saved.ContentType
	origin, upstream, action := info.OriginModelName, info.UpstreamModelName, info.Action
	if _, err := a.buildSubmit(c, info); err != nil {
		return err
	}
	if origin != info.OriginModelName || upstream != info.UpstreamModelName || action != info.Action {
		return errors.New("deferred task builder changed its model or action")
	}
	return nil
}

// PollImageTask performs one bounded query. Batch adapters receive one task
// and keep their usual per-entry normalization and usage hooks.
func (a *TaskAdaptor) PollImageTask(ctx context.Context, task *model.Task, limit int64) (*relaycommon.TaskInfo, []byte, error) {
	a.pollContext = ctx
	defer func() { a.pollContext = nil }()
	base, key, proxy := a.info.ChannelBaseUrl, a.info.ApiKey, a.info.ChannelSetting.Proxy
	var resp *http.Response
	var err error
	switch a.FetchMode() {
	case "batch":
		resp, err = a.FetchBatchTasks(base, key, []*model.Task{task}, proxy)
	case "per_task":
		resp, err = a.FetchTask(base, key, task, proxy)
	default:
		return nil, nil, errors.New("image plugin does not support polling")
	}
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
		return &relaycommon.TaskInfo{Status: model.TaskStatusFailure}, nil, nil
	}
	if resp.StatusCode/100 != 2 {
		return nil, nil, errors.New("upstream image task query failed")
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(body)) > limit {
		return nil, nil, errors.New("upstream image task query exceeds the response limit")
	}
	if a.FetchMode() == "batch" {
		results, err := a.ParseBatchResult([]*model.Task{task}, resp, body)
		if err != nil {
			return nil, nil, err
		}
		entry := results[task.GetUpstreamTaskID()]
		if entry == nil {
			return nil, nil, errors.New("image task was absent from the batch response")
		}
		body, err = common.Marshal(entry.Data)
		return &entry.TaskInfo, body, err
	}
	result, err := a.ParseTaskResult(task, resp, body)
	if err == nil && !kitutil.Valid(body) {
		body, err = common.Marshal(string(body))
	}
	return result, body, err
}
