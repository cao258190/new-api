package model

import (
	"encoding/json"
	"math"

	"github.com/QuantumNous/new-api/common"
)

// LogCacheUsage contains the total input, cache reads and writes that explain
// the settled usage in a request log.
type LogCacheUsage struct {
	InputTokens      int64 `json:"input_tokens"`
	CacheReadTokens  int64 `json:"cache_read_tokens"`
	CacheWriteTokens int64 `json:"cache_write_tokens"`
}

// Valid reports whether these counts can explain a cache hit rate.
func (usage LogCacheUsage) Valid() bool {
	return usage.InputTokens > 0 && usage.CacheReadTokens >= 0 &&
		usage.CacheReadTokens <= usage.InputTokens && usage.CacheWriteTokens >= 0
}

// legacyLogCacheUsage recovers settled counts before stripping admin metadata.
// Earlier logs either omitted cache_usage or used the pre-rewrite counts.
func legacyLogCacheUsage(log *Log, other map[string]json.RawMessage) *LogCacheUsage {
	_, hasCacheUsage := other["cache_usage"]
	if log.Type != LogTypeConsume || other["admin_info"] == nil {
		return nil
	}
	var admin struct {
		TokenUsage *struct {
			LogCacheUsage
			Version    int  `json:"version"`
			Successful bool `json:"successful"`
			Covered    bool `json:"covered"`
		} `json:"token_usage"`
		UsageBillingPath string          `json:"usage_billing_path"`
		LocalCountTokens bool            `json:"local_count_tokens"`
		ResponseUsage    json.RawMessage `json:"response_usage"`
	}
	if err := common.Unmarshal(other["admin_info"], &admin); err != nil || admin.LocalCountTokens {
		return nil
	}
	if raw := other["stream_status"]; raw != nil {
		var status struct {
			Status         string `json:"status"`
			ResponseStatus string `json:"response_status"`
		}
		if err := common.Unmarshal(raw, &status); err != nil || status.Status != "ok" ||
			(status.ResponseStatus != "" && status.ResponseStatus != "completed") {
			return nil
		}
	}
	if len(admin.ResponseUsage) > 0 {
		var audit struct {
			After *struct {
				InputTokens      int64 `json:"inputTokens"`
				CacheReadTokens  int64 `json:"cacheReadTokens"`
				CacheWriteTokens int64 `json:"cacheWriteTokens"`
			} `json:"after"`
		}
		if common.Unmarshal(admin.ResponseUsage, &audit) == nil && audit.After != nil {
			after := audit.After
			counts := &LogCacheUsage{InputTokens: after.InputTokens, CacheReadTokens: after.CacheReadTokens, CacheWriteTokens: after.CacheWriteTokens}
			if counts.Valid() {
				return counts
			}
		}
		return nil
	}
	if hasCacheUsage {
		return nil
	}
	if facts := admin.TokenUsage; facts != nil {
		if facts.Version == 1 && facts.Successful && facts.Covered && facts.Valid() {
			return &facts.LogCacheUsage
		}
		return nil
	}
	switch admin.UsageBillingPath {
	case "billing-usage-openai", "billing-usage-anthropic", "billing-usage-gemini":
	default:
		return nil
	}
	var saved struct {
		CacheReadTokens  int64  `json:"cache_tokens"`
		CacheWriteTokens *int64 `json:"cache_write_tokens"`
		CacheCreation    int64  `json:"cache_creation_tokens"`
		CacheCreation5m  int64  `json:"cache_creation_tokens_5m"`
		CacheCreation1h  int64  `json:"cache_creation_tokens_1h"`
		InputTokensTotal int64  `json:"input_tokens_total"`
		UsageSemantic    string `json:"usage_semantic"`
	}
	if err := common.UnmarshalJsonStr(log.Other, &saved); err != nil || saved.CacheReadTokens <= 0 {
		return nil
	}
	if saved.CacheCreation5m < 0 || saved.CacheCreation1h < 0 || saved.CacheCreation5m > math.MaxInt64-saved.CacheCreation1h {
		return nil
	}
	write := max(saved.CacheCreation, saved.CacheCreation5m+saved.CacheCreation1h)
	if saved.CacheWriteTokens != nil {
		write = *saved.CacheWriteTokens
	}
	input := saved.InputTokensTotal
	if saved.UsageSemantic == "anthropic" && input == 0 {
		ordinary := int64(log.PromptTokens)
		if ordinary < 0 || write < 0 || saved.CacheReadTokens > math.MaxInt64-ordinary || write > math.MaxInt64-ordinary-saved.CacheReadTokens {
			return nil
		}
		input = ordinary + saved.CacheReadTokens + write
	}
	counts := &LogCacheUsage{InputTokens: input, CacheReadTokens: saved.CacheReadTokens, CacheWriteTokens: write}
	if !counts.Valid() {
		return nil
	}
	return counts
}
