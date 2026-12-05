package openai

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"

	"github.com/MoeForge/moego/ojson"
	"github.com/gin-gonic/gin"
)

func OaiResponsesHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	defer service.CloseResponseBodyGracefully(resp)

	// read response body
	var responsesResponse dto.OpenAIResponsesResponse
	responseBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeReadResponseBodyFailed, http.StatusInternalServerError)
	}
	err = common.Unmarshal(responseBody, &responsesResponse)
	if err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
	}
	if oaiError := responsesResponse.GetOpenAIError(); oaiError != nil && oaiError.Type != "" {
		return nil, types.WithOpenAIError(*oaiError, resp.StatusCode)
	}

	info.ObserveResponseModel(responsesResponse.Model)
	responseBody = rewriteSGLangResponsesCreatedAt(info, responseBody, "created_at", responsesResponse.CreatedAt)

	// compute usage
	usage := &dto.Usage{}
	service.ApplyResponsesUsage(usage, responsesResponse.Usage)
	if rewritten := info.RewriteResponseUsage(usage); rewritten != usage {
		usage = rewritten
		responseBody, err = PatchResponseUsageJSON(responseBody, "usage", types.RelayFormatOpenAIResponses, usage)
		if err != nil {
			return nil, types.NewError(err, types.ErrorCodeBadResponseBody)
		}
	}
	// Count actual tool invocations from Output (not tool declarations).
	for _, output := range responsesResponse.Output {
		switch output.Type {
		case dto.BuildInCallWebSearchCall:
			info.CountBillableToolCall(dto.BuildInCallWebSearchCall, "")
		case dto.BuildInCallFileSearchCall:
			info.CountBillableToolCall(dto.BuildInCallFileSearchCall, "")
		case dto.BuildInCallFunctionCall:
			info.CountBillableToolCall(dto.BuildInCallFunctionCall, output.Name)
		}
	}
	info.ApplyVendorToolUsage(responseBody)

	imageCounter := &relaycommon.ImageGenerationCallCounter{}
	for i := range responsesResponse.Output {
		imageCounter.Observe(&responsesResponse.Output[i], &i)
	}
	imageCounter.Commit(info)
	service.IOCopyBytesGracefully(c, resp, responseBody)

	return usage, nil
}

func OaiResponsesStreamHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	if resp == nil || resp.Body == nil {
		logger.LogError(c, common.LogText("invalid response or response body"))
		return nil, types.NewError(fmt.Errorf("invalid response"), types.ErrorCodeBadResponse)
	}

	defer service.CloseResponseBodyGracefully(resp)

	accumulator := service.NewResponsesUsageAccumulator(info)
	firstTokenFilter := &responsesFirstTokenFilter{}

	helper.StreamScannerHandler(c, resp, info, func(data string, sr *helper.StreamResult) {

		// 检查当前数据是否包含 completed 状态和 usage 信息
		var streamResponse dto.ResponsesStreamResponse
		if err := common.UnmarshalJsonStr(data, &streamResponse); err != nil {
			logger.LogError(c, common.LogText("failed to unmarshal stream response: %s", err.Error()))
			sr.Error(err)
			return
		}
		if streamResponse.Response != nil {
			data = string(rewriteSGLangResponsesCreatedAt(info, []byte(data), "response.created_at", streamResponse.Response.CreatedAt))
		}
		accumulator.Observe(&streamResponse, common.StringToByteSlice(data))
		filteredData, filtered, err := firstTokenFilter.Filter(common.StringToByteSlice(data))
		if err != nil {
			sr.Stop(err)
			return
		}
		if filtered {
			return
		}
		data = string(filteredData)
		if info.ResponseUsageRewrite != nil && streamResponse.Response != nil && (streamResponse.Type == "response.completed" || streamResponse.Type == "response.done" ||
			streamResponse.Type == "response.failed" || streamResponse.Type == "response.incomplete" ||
			streamResponse.Type == "response.cancelled" || streamResponse.Type == "response.canceled") {
			original := accumulator.Finish()
			if rewritten := info.RewriteResponseUsage(original); rewritten != original {
				patched, err := PatchResponseUsageJSON([]byte(data), "response.usage", types.RelayFormatOpenAIResponses, rewritten)
				if err != nil {
					sr.Stop(err)
					return
				}
				data = string(patched)
			}
		} else {
			patched, err := RewriteResponseUsageJSON(info, []byte(data), types.RelayFormatOpenAIResponses)
			if err != nil {
				sr.Stop(err)
				return
			}
			data = string(patched)
		}
		if err := helper.ResponseChunkData(c, streamResponse, data); err != nil {
			sr.Stop(err)
			return
		}
		if (streamResponse.Type == "response.completed" || streamResponse.Type == "response.done") &&
			streamResponse.Response != nil && info.StreamStatus.ResponseOutcome() == string(relaycommon.ResponseOutcomeCompleted) {
			sr.Done()
		}
	}, helper.WithFirstResponsePredicate(hasResponsesStreamOutput))

	common.SetContextKey(c, constant.ContextKeyResponseStreamStatus, info.StreamStatus)
	info.StreamStatus.RequireTerminal()
	return info.RewriteResponseUsage(accumulator.Finish()), nil
}

type responsesFirstTokenFilter struct {
	enabled             bool
	placeholderItemIDs  map[string]struct{}
	placeholderIndex    int64
	hasPlaceholderIndex bool
	nextSequenceNumber  int
}

func (filter *responsesFirstTokenFilter) Filter(data []byte) ([]byte, bool, error) {
	eventType := ojson.GetBytes(data, "type").String()
	if eventType == "response.created" && strings.HasPrefix(ojson.GetBytes(data, "response.id").String(), "resp_ft_") {
		filter.enabled = true
	}
	if !filter.enabled {
		return data, false, nil
	}

	if eventType == "response.output_item.added" {
		itemID := ojson.GetBytes(data, "item.id").String()
		outputIndex := ojson.GetBytes(data, "output_index")
		content := ojson.GetBytes(data, "item.content").Array()
		if strings.HasPrefix(itemID, "msg_ft_") && outputIndex.Exists() && outputIndex.Int() == 0 &&
			ojson.GetBytes(data, "item.type").String() == "message" &&
			ojson.GetBytes(data, "item.role").String() == "assistant" && len(content) == 0 {
			if filter.placeholderItemIDs == nil {
				filter.placeholderItemIDs = make(map[string]struct{})
			}
			filter.placeholderItemIDs[itemID] = struct{}{}
			filter.placeholderIndex = outputIndex.Int()
			filter.hasPlaceholderIndex = true
			return nil, true, nil
		}
	}

	if _, found := filter.placeholderItemIDs[ojson.GetBytes(data, "item_id").String()]; found {
		return nil, true, nil
	}
	if _, found := filter.placeholderItemIDs[ojson.GetBytes(data, "item.id").String()]; found {
		return nil, true, nil
	}

	if eventType == "response.completed" || eventType == "response.done" || eventType == "response.incomplete" {
		output := ojson.GetBytes(data, "response.output")
		if output.IsArray() && len(filter.placeholderItemIDs) > 0 {
			items := make([]any, 0, len(output.Array()))
			for _, item := range output.Array() {
				if _, found := filter.placeholderItemIDs[ojson.GetBytes(common.StringToByteSlice(item.Raw), "id").String()]; found {
					continue
				}
				items = append(items, json.RawMessage(item.Raw))
			}
			var err error
			data, err = ojson.SetBytes(data, "response.output", items)
			if err != nil {
				return nil, false, err
			}
		}
	}

	if outputIndex := ojson.GetBytes(data, "output_index"); filter.hasPlaceholderIndex && outputIndex.Exists() && outputIndex.Int() > filter.placeholderIndex {
		var err error
		data, err = ojson.SetBytes(data, "output_index", outputIndex.Int()-1)
		if err != nil {
			return nil, false, err
		}
	}
	if sequenceNumber := ojson.GetBytes(data, "sequence_number"); sequenceNumber.Exists() {
		var err error
		data, err = ojson.SetBytes(data, "sequence_number", filter.nextSequenceNumber)
		if err != nil {
			return nil, false, err
		}
		filter.nextSequenceNumber++
	}

	return data, false, nil
}

func hasResponsesStreamOutput(data string) bool {
	eventType := ojson.GetBytes(common.StringToByteSlice(data), "type").String()
	itemID := ojson.GetBytes(common.StringToByteSlice(data), "item_id").String()
	if itemID == "" {
		itemID = ojson.GetBytes(common.StringToByteSlice(data), "item.id").String()
	}
	if strings.HasPrefix(itemID, "msg_ft_") {
		return false
	}

	switch eventType {
	case "response.output_text.delta", "response.output_text.done", "response.refusal.delta",
		"response.reasoning_summary_text.delta", "response.reasoning_text.delta",
		"response.function_call_arguments.delta", "response.custom_tool_call_input.delta",
		"response.audio.delta", "response.audio_transcript.delta":
		text := ojson.GetBytes(common.StringToByteSlice(data), "delta").String()
		if eventType == "response.output_text.done" {
			text = ojson.GetBytes(common.StringToByteSlice(data), "text").String()
		}
		return text != ""
	case "response.image_generation_call.partial_image":
		return true
	default:
		return false
	}
}

func rewriteSGLangResponsesCreatedAt(info *relaycommon.RelayInfo, payload []byte, path string, createdAt dto.IntValue) []byte {
	if info.GetChannelType() != constant.ChannelTypeSGLang {
		return payload
	}
	if !ojson.GetBytes(payload, path).Exists() {
		return payload
	}
	patched, err := ojson.SetBytes(payload, path, int(createdAt))
	if err != nil {
		return payload
	}
	return patched
}
