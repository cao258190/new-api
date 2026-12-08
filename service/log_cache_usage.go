package service

import (
	"math"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/gin-gonic/gin"
)

// settledLogCacheUsage reports the cache breakdown used to settle the request.
// A nil result indicates there was no reliable cache rate.
func settledLogCacheUsage(ctx *gin.Context, info *relaycommon.RelayInfo, usage *dto.Usage) *model.LogCacheUsage {
	if status := info.StreamStatus; status != nil {
		outcome := status.OutcomeSnapshot()
		if outcome.HasErrors ||
			(outcome.Response != relaycommon.ResponseOutcomeUnknown && outcome.Response != relaycommon.ResponseOutcomeCompleted) ||
			(outcome.ExpectsTerminal && outcome.Response != relaycommon.ResponseOutcomeCompleted) ||
			(info.IsStream && !status.IsNormalEnd()) {
			return nil
		}
	}
	if usage == nil || info.ResponseUsageEstimated || common.GetContextKeyBool(ctx, constant.ContextKeyLocalCountTokens) ||
		(usage.BillingUsage != nil && usage.BillingUsage.Estimated) {
		return nil
	}
	if isLegacyClaudeDerivedOpenAIUsage(info, usage) {
		return nil
	}

	details := usage.PromptTokensDetails
	read, reported := details.CachedTokens, details.ReportsCacheRead()
	if !reported && usage.InputTokensDetails != nil {
		read, reported = usage.InputTokensDetails.CachedTokens, usage.InputTokensDetails.ReportsCacheRead()
	}
	if read == 0 {
		read = usage.PromptCacheHitTokens
	}
	// Native Anthropic and Gemini omit cache counts when there was no hit.
	// Compatible OpenAI responses can omit the count even when they read cache.
	if read == 0 && !reported && !usage.ResponseUsageRewritten &&
		usage.UsageSource != dto.BillingUsageSourceClaudeMessages && usage.UsageSource != dto.BillingUsageSourceGeminiChat {
		return nil
	}

	input := int64(usage.PromptTokens)
	write := int64(details.CacheCreationTokensTotal())
	if usage.InputTokensDetails != nil {
		write = max(write, int64(usage.InputTokensDetails.CacheCreationTokensTotal()))
	}
	semantic := usageSemanticFromUsage(info, usage)
	if info.ChannelMeta != nil && info.ChannelType == constant.ChannelTypeOpenRouter && usage.UsageSemantic == "" {
		// OpenRouter's legacy prompt count already includes cache reads and writes.
		semantic = dto.BillingUsageSemanticOpenAI
	}
	if semantic == dto.BillingUsageSemanticAnthropic {
		shortWrite, longWrite := int64(usage.ClaudeCacheCreation5mTokens), int64(usage.ClaudeCacheCreation1hTokens)
		if details.CachedCreationTokens < 0 || shortWrite < 0 || longWrite < 0 || shortWrite > math.MaxInt64-longWrite {
			return nil
		}
		write = max(write, shortWrite+longWrite)
		if input < 0 || read < 0 || int64(read) > math.MaxInt64-input || write > math.MaxInt64-input-int64(read) {
			return nil
		}
		input += int64(read) + write
	} else if usage.InputTokens > 0 {
		input = int64(usage.InputTokens)
	}
	counts := &model.LogCacheUsage{InputTokens: input, CacheReadTokens: int64(read), CacheWriteTokens: write}
	if !counts.Valid() {
		return nil
	}
	return counts
}
