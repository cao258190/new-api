package setting

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/types"
)

// GroupNames stores labels by permanent string ID. Existing group strings are
// legacy IDs; changing a label never rewrites routing or billing references.
const GroupNamesOption = "GroupNames"

var groupNames = types.NewRWMap[string, string]()

func ValidateGroupNames(value string) error {
	var names map[string]string
	if err := common.UnmarshalJsonStr(value, &names); err != nil || names == nil {
		return common.NewMessage("Group names must be a JSON object of group IDs and names")
	}
	for id, name := range names {
		if id == "" || strings.TrimSpace(id) != id || utf8.RuneCountInString(id) > 64 ||
			strings.Contains(id, ",") || strings.ContainsFunc(id, unicode.IsControl) {
			return common.NewMessage("Invalid group ID")
		}
		if strings.TrimSpace(name) == "" || utf8.RuneCountInString(name) > 100 || strings.ContainsFunc(name, unicode.IsControl) {
			return common.NewMessage("Group names must contain 1 to 100 characters without control characters")
		}
	}
	return nil
}

func UpdateGroupNames(value string) error {
	if err := ValidateGroupNames(value); err != nil {
		return err
	}
	return types.LoadFromJsonString(groupNames, value)
}

// GetGroupName falls back to the legacy ID for existing installations and logs.
func GetGroupName(id string) string {
	if name, ok := groupNames.Get(id); ok {
		return name
	}
	return id
}

// GetGroupNames returns labels only for the caller's already-authorized IDs.
func GetGroupNames(ids []string) map[string]string {
	names := make(map[string]string, len(ids))
	for _, id := range ids {
		names[id] = GetGroupName(id)
	}
	return names
}

// GetAllGroupNames is for administrators, including labels for inactive groups.
func GetAllGroupNames() map[string]string {
	return groupNames.ReadAll()
}

func GroupNamesJSONString() string {
	return groupNames.MarshalJSONString()
}
