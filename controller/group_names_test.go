package controller

import (
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Renaming only writes display metadata: existing routing, billing references
// and authentication versions must survive persistence and node reloads.
func TestGroupRenameDatabaseMatrix(t *testing.T) {
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := modelManagementDB(t, dialect.kind, os.Getenv(dialect.env))
			require.NoError(t, db.AutoMigrate(&model.Token{}, &model.Task{}, &model.UserSubscription{}, &model.SystemTask{}))
			originalNames := setting.GroupNamesJSONString()
			originalRatios := ratio_setting.GroupRatio2JSONString()
			originalSpecial := ratio_setting.GroupGroupRatio2JSONString()
			originalUsable := setting.UserUsableGroups2JSONString()
			originalAuto := setting.AutoGroups2JsonString()
			t.Cleanup(func() {
				require.NoError(t, setting.UpdateGroupNames(originalNames))
				require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(originalRatios))
				require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(originalSpecial))
				require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(originalUsable))
				require.NoError(t, setting.UpdateAutoGroupsByJsonString(originalAuto))
			})
			require.NoError(t, setting.UpdateGroupNames(`{}`))
			for key, value := range map[string]string{
				"GroupRatio":       `{"default":1,"vip":0.8,"hidden":2}`,
				"GroupGroupRatio":  `{"default":{"vip":0.6}}`,
				"UserUsableGroups": `{"default":"Standard","vip":"Premium"}`,
				"AutoGroups":       `["vip","default"]`,
			} {
				require.NoError(t, model.UpdateOption(key, value))
			}
			user := model.User{Username: "group-id-user", AffCode: "group-id-user", Group: "default", AuthVersion: 7}
			require.NoError(t, db.Create(&user).Error)
			token := model.Token{UserId: user.Id, Key: "group-id-test-key", Group: "vip", AutoGroups: `["vip","default"]`}
			require.NoError(t, db.Create(&token).Error)
			channel := model.Channel{Name: "group-id-channel", Group: "vip,default", Models: "group-id-model", Status: common.ChannelStatusEnabled}
			require.NoError(t, db.Create(&channel).Error)
			require.NoError(t, channel.AddAbilities(db))
			task := model.Task{TaskID: "group-id-task", UserId: user.Id, Group: "vip"}
			require.NoError(t, db.Create(&task).Error)
			subscription := model.UserSubscription{UserId: user.Id, UpgradeGroup: "vip", PrevUserGroup: "default", DowngradeGroup: "default"}
			require.NoError(t, db.Create(&subscription).Error)
			before := service.GetUserGroupRatio("default", "vip")
			assert.Equal(t, "vip", setting.GetGroupName("vip"), "legacy groups work before names are configured")

			var response struct{ Success bool }
			modelManagementRequest(t, UpdateOption, http.MethodPut, "/api/option/", OptionUpdateRequest{
				Key: setting.GroupNamesOption, Value: `{"vip":"高速线路","hidden":"Private group"}`,
			}, &response)
			require.True(t, response.Success)
			var stored model.Option
			require.NoError(t, db.Where(&model.Option{Key: setting.GroupNamesOption}).First(&stored).Error)
			assert.JSONEq(t, `{"vip":"高速线路","hidden":"Private group"}`, stored.Value)

			// Repeat the existing options reload used by restart and multi-node sync.
			for range 2 {
				require.NoError(t, setting.UpdateGroupNames(`{}`))
				require.NoError(t, model.LoadOptionsFromDatabase())
				assert.Equal(t, "高速线路", setting.GetGroupName("vip"))
				selected, err := model.GetRandomSatisfiedChannel("vip", "group-id-model", 0, nil)
				require.NoError(t, err)
				require.NotNil(t, selected)
				assert.Equal(t, channel.Id, selected.Id)
				assert.Equal(t, before, service.GetUserGroupRatio("default", "vip"))
				assert.Equal(t, []string{"vip", "default"}, service.GetUserAutoGroup("default"))
			}
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, "default", user.Group)
			assert.EqualValues(t, 7, user.AuthVersion)
			require.NoError(t, db.First(&token, token.Id).Error)
			assert.Equal(t, "vip", token.Group)
			assert.JSONEq(t, `["vip","default"]`, token.AutoGroups)
			require.NoError(t, db.First(&channel, channel.Id).Error)
			assert.Equal(t, "vip,default", channel.Group)
			require.NoError(t, db.First(&task, task.ID).Error)
			assert.Equal(t, "vip", task.Group)
			require.NoError(t, db.First(&subscription, subscription.Id).Error)
			assert.Equal(t, "vip", subscription.UpgradeGroup)
			assert.Equal(t, "default", subscription.PrevUserGroup)
			assert.Equal(t, "default", subscription.DowngradeGroup)

			var groups struct {
				Success bool
				Data    map[string]struct{ ID, Name string }
			}
			modelManagementRequest(t, func(c *gin.Context) { c.Set("id", user.Id); GetUserGroups(c) }, http.MethodGet, "/api/user/self/groups", nil, &groups)
			require.True(t, groups.Success)
			assert.Equal(t, "vip", groups.Data["vip"].ID)
			assert.Equal(t, "高速线路", groups.Data["vip"].Name)
			assert.NotContains(t, groups.Data, "hidden")
			var metadata struct {
				Success bool
				Data    map[string]string
			}
			modelManagementRequest(t, func(c *gin.Context) { c.Set("id", user.Id); c.Set("role", common.RoleCommonUser); GetGroupNames(c) }, http.MethodGet, "/api/user/self/group-names", nil, &metadata)
			require.True(t, metadata.Success)
			assert.Equal(t, "高速线路", metadata.Data["vip"])
			assert.NotContains(t, metadata.Data, "hidden")

			for _, value := range []string{`null`, `[]`, `{"vip":3}`, `{"":"x"}`, `{"a,b":"x"}`, `{"vip":" "}`, `{"vip":"a\nb"}`, `{"vip":"` + strings.Repeat("长", 101) + `"}`} {
				response.Success = true
				modelManagementRequest(t, UpdateOption, http.MethodPut, "/api/option/", OptionUpdateRequest{Key: setting.GroupNamesOption, Value: value}, &response)
				assert.False(t, response.Success, value)
				assert.Equal(t, "高速线路", setting.GetGroupName("vip"))
			}
			require.NoError(t, db.Where(&model.Option{Key: setting.GroupNamesOption}).First(&stored).Error)
			assert.JSONEq(t, `{"vip":"高速线路","hidden":"Private group"}`, stored.Value)
		})
	}
}
