package model

import (
	"testing"

	"github.com/QuantumNous/new-api/common"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestFormatUserLogsStripsQuotaSaturation verifies the admin-only quota
// saturation marker (nested under other.admin_info) is removed for non-admin
// log views, since formatUserLogs strips the whole admin_info object.
func TestFormatUserLogsStripsQuotaSaturation(t *testing.T) {
	other := common.MapToJsonStr(map[string]any{
		"model_price": 0.004,
		"admin_info": map[string]any{
			"quota_saturation": map[string]any{
				"op":      "QuotaFromDecimal",
				"kind":    "overflow",
				"clamped": common.MaxQuota,
			},
		},
	})
	logs := []*Log{{Other: other}}

	formatUserLogs(logs, 0)

	parsed, err := common.StrToMap(logs[0].Other)
	require.NoError(t, err)
	_, hasAdminInfo := parsed["admin_info"]
	require.False(t, hasAdminInfo, "admin_info (and nested quota_saturation) must be stripped for non-admin views")
	// Non-admin billing fields remain visible.
	require.Contains(t, parsed, "model_price")
}

func TestPluginLogVisibilityIsRoleSeparated(t *testing.T) {
	other := common.MapToJsonStr(map[string]any{
		"model_price":        1.25,
		"cache_write_tokens": 8,
		"request_plugins":    []map[string]any{{"plugin": "usage-rewrite", "stage": "usage"}},
		"admin_info": map[string]any{
			"request_plugins": []map[string]any{{"plugin": "usage-rewrite", "stage": "usage", "action": "continue"}},
			"response_usage":  map[string]any{"before": 11, "after": 3},
			"task_plugin": map[string]any{
				"key":     "document-parser",
				"name":    "Document Parser",
				"version": "1.2.3",
			},
		},
		"root_info": map[string]any{
			"upstream_task_id": "upstream-private",
			"task_plugin": map[string]any{
				"generation": 42,
			},
		},
	})

	t.Run("user", func(t *testing.T) {
		logs := []*Log{{Other: other}}
		formatUserLogs(logs, 0)

		parsed, err := common.StrToMap(logs[0].Other)
		require.NoError(t, err)
		assert.NotContains(t, parsed, "admin_info")
		assert.NotContains(t, parsed, "root_info")
		assert.Equal(t, 1.25, parsed["model_price"])
		assert.NotContains(t, parsed, "request_plugins")
		assert.EqualValues(t, 8, parsed["cache_write_tokens"])
	})

	t.Run("admin", func(t *testing.T) {
		logs := []*Log{{Other: other}}
		FormatAdminLogs(logs)

		parsed, err := common.StrToMap(logs[0].Other)
		require.NoError(t, err)
		assert.Contains(t, parsed, "admin_info")
		assert.NotContains(t, parsed, "root_info")
		assert.Contains(t, parsed, "request_plugins")
		adminInfo := parsed["admin_info"].(map[string]any)
		assert.Contains(t, adminInfo, "response_usage")
		assert.Contains(t, adminInfo, "request_plugins")
	})

	t.Run("root", func(t *testing.T) {
		logs := []*Log{{Other: other}}
		FormatRootLogs(logs)

		parsed, err := common.StrToMap(logs[0].Other)
		require.NoError(t, err)
		assert.Contains(t, parsed, "admin_info")
		assert.Contains(t, parsed, "root_info")
	})
}

func TestFormatUserLogsRecoversCacheUsageWithoutExposingAuditData(t *testing.T) {
	for _, tc := range []struct {
		name, legacy string
		want         *LogCacheUsage
	}{
		{
			name:   "older dashboard measurement keeps a known zero",
			legacy: `{"cache_tokens":1000,"admin_info":{"token_usage":{"version":1,"successful":true,"covered":true,"input_tokens":4000,"cache_read_tokens":0,"cache_write_tokens":0}}}`,
			want:   &LogCacheUsage{InputTokens: 4000},
		},
		{
			name:   "earlier cache measurement is corrected to rewritten settlement usage",
			legacy: `{"cache_usage":{"input_tokens":4000,"cache_read_tokens":3950,"cache_write_tokens":0},"cache_tokens":3960,"admin_info":{"response_usage":{"before":{"inputTokens":4000,"cacheReadTokens":3960,"cacheWriteTokens":0},"after":{"inputTokens":4000,"cacheReadTokens":3760,"cacheWriteTokens":0}}}}`,
			want:   &LogCacheUsage{InputTokens: 4000, CacheReadTokens: 3760},
		},
		{
			name:   "Anthropic write buckets do not duplicate the total",
			legacy: `{"cache_tokens":3000,"cache_write_tokens":500,"cache_creation_tokens":500,"cache_creation_tokens_5m":200,"cache_creation_tokens_1h":300,"usage_semantic":"anthropic","admin_info":{"usage_billing_path":"billing-usage-anthropic"}}`,
			want:   &LogCacheUsage{InputTokens: 4000, CacheReadTokens: 3000, CacheWriteTokens: 500},
		},
		{
			name:   "OpenAI total already includes cache reads",
			legacy: `{"cache_tokens":3000,"input_tokens_total":4000,"admin_info":{"usage_billing_path":"billing-usage-openai"}}`,
			want:   &LogCacheUsage{InputTokens: 4000, CacheReadTokens: 3000},
		},
		{
			name:   "ambiguous legacy zero stays unknown",
			legacy: `{"cache_tokens":0,"input_tokens_total":4000,"admin_info":{"usage_billing_path":"billing-usage-openai"}}`,
		},
		{
			name:   "new unavailable measurement blocks fallback to rewritten usage",
			legacy: `{"cache_usage":null,"cache_tokens":3000,"admin_info":{"response_usage":{"before":{"inputTokens":4000,"cacheReadTokens":3000}}}}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			log := &Log{Type: LogTypeConsume, PromptTokens: 500, Other: tc.legacy}
			formatUserLogs([]*Log{log}, 0)
			var got struct {
				CacheUsage *LogCacheUsage    `json:"cache_usage"`
				AdminInfo  common.RawMessage `json:"admin_info"`
			}
			require.NoError(t, common.UnmarshalJsonStr(log.Other, &got))
			assert.Equal(t, tc.want, got.CacheUsage)
			assert.Empty(t, got.AdminInfo)
		})
	}
}

func TestLegacyLogOtherVisibilityIsRoleSeparated(t *testing.T) {
	other := common.MapToJsonStr(map[string]any{
		"request_path":  "/v1/chat/completions",
		"channel_id":    202,
		"channel_name":  "legacy-secret-channel",
		"channel_type":  1,
		"reject_reason": "legacy-policy-rejection",
		"admin_info": map[string]any{
			"existing_admin_field": "preserved",
		},
		"root_info": map[string]any{
			"upstream_request_id": "upstream-private",
		},
		"audit_info": map[string]any{
			"method": "POST",
		},
	})

	t.Run("user", func(t *testing.T) {
		logs := []*Log{{
			Id:          99,
			ChannelId:   77,
			ChannelName: "resolved-secret-channel",
			Other:       other,
		}}

		formatUserLogs(logs, 10)

		assert.Equal(t, 11, logs[0].Id)
		assert.Equal(t, 77, logs[0].ChannelId)
		assert.Empty(t, logs[0].ChannelName)
		parsed, err := common.StrToMap(logs[0].Other)
		require.NoError(t, err)
		assert.Equal(t, "/v1/chat/completions", parsed["request_path"])
		for _, key := range []string{
			"channel_id",
			"channel_name",
			"channel_type",
			"reject_reason",
			"admin_info",
			"root_info",
			"audit_info",
		} {
			assert.NotContains(t, parsed, key)
		}
	})

	t.Run("admin", func(t *testing.T) {
		logs := []*Log{{Other: other}}

		FormatAdminLogs(logs)

		parsed, err := common.StrToMap(logs[0].Other)
		require.NoError(t, err)
		assert.Equal(t, "legacy-secret-channel", parsed["channel_name"])
		assert.NotContains(t, parsed, "reject_reason")
		assert.NotContains(t, parsed, "root_info")
		assert.Contains(t, parsed, "audit_info")
		adminInfo, ok := parsed["admin_info"].(map[string]any)
		require.True(t, ok)
		assert.Equal(t, "preserved", adminInfo["existing_admin_field"])
		assert.Equal(t, "legacy-policy-rejection", adminInfo["reject_reason"])
	})

	t.Run("root", func(t *testing.T) {
		logs := []*Log{{Other: other}}

		FormatRootLogs(logs)

		parsed, err := common.StrToMap(logs[0].Other)
		require.NoError(t, err)
		assert.Equal(t, "legacy-secret-channel", parsed["channel_name"])
		assert.NotContains(t, parsed, "reject_reason")
		assert.Contains(t, parsed, "root_info")
		assert.Contains(t, parsed, "audit_info")
		adminInfo, ok := parsed["admin_info"].(map[string]any)
		require.True(t, ok)
		assert.Equal(t, "preserved", adminInfo["existing_admin_field"])
		assert.Equal(t, "legacy-policy-rejection", adminInfo["reject_reason"])
	})
}

func TestLegacyRejectReasonDoesNotOverrideScopedValue(t *testing.T) {
	other := common.MapToJsonStr(map[string]any{
		"reject_reason": "legacy-value",
		"admin_info": map[string]any{
			"reject_reason": "scoped-value",
		},
	})
	logs := []*Log{{Other: other}}

	FormatRootLogs(logs)

	parsed, err := common.StrToMap(logs[0].Other)
	require.NoError(t, err)
	assert.NotContains(t, parsed, "reject_reason")
	adminInfo, ok := parsed["admin_info"].(map[string]any)
	require.True(t, ok)
	assert.Equal(t, "scoped-value", adminInfo["reject_reason"])
}

func TestLegacyRejectReasonHandlesNullAdminInfo(t *testing.T) {
	logs := []*Log{{Other: `{"reject_reason":"legacy-value","admin_info":null}`}}

	FormatAdminLogs(logs)

	parsed, err := common.StrToMap(logs[0].Other)
	require.NoError(t, err)
	assert.NotContains(t, parsed, "reject_reason")
	adminInfo, ok := parsed["admin_info"].(map[string]any)
	require.True(t, ok)
	assert.Equal(t, "legacy-value", adminInfo["reject_reason"])
}

func TestLogFormattingPreservesLargeIntegerLexemes(t *testing.T) {
	const other = `{"public_id":9007199254740993,"admin_info":{"admin_id":9007199254740995},"root_info":{"generation":18446744073709551615}}`

	t.Run("user", func(t *testing.T) {
		logs := []*Log{{Other: other}}

		formatUserLogs(logs, 0)

		assert.Contains(t, logs[0].Other, `"public_id":9007199254740993`)
		assert.NotContains(t, logs[0].Other, "admin_id")
		assert.NotContains(t, logs[0].Other, "generation")
	})

	t.Run("admin", func(t *testing.T) {
		logs := []*Log{{Other: other}}

		FormatAdminLogs(logs)

		assert.Contains(t, logs[0].Other, `"public_id":9007199254740993`)
		assert.Contains(t, logs[0].Other, `"admin_id":9007199254740995`)
		assert.NotContains(t, logs[0].Other, "generation")
	})

	t.Run("root", func(t *testing.T) {
		logs := []*Log{{Other: other}}

		FormatRootLogs(logs)

		assert.Equal(t, other, logs[0].Other)
	})

	t.Run("unprivileged", func(t *testing.T) {
		const unprivileged = `{"public_id":9007199254740993,"model_price":0.004}`

		userLogs := []*Log{{Other: unprivileged}}
		formatUserLogs(userLogs, 0)
		assert.Equal(t, unprivileged, userLogs[0].Other)

		adminLogs := []*Log{{Other: unprivileged}}
		FormatAdminLogs(adminLogs)
		assert.Equal(t, unprivileged, adminLogs[0].Other)
	})
}
