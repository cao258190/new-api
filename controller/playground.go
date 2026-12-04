package controller

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"

	"github.com/gin-gonic/gin"
)

func Playground(c *gin.Context) {
	playgroundRelay(c, types.RelayFormatOpenAI, false)
}

func PlaygroundImage(c *gin.Context) {
	playgroundRelay(c, types.RelayFormatOpenAIImage, true)
}

// PlaygroundImageTask queues an image task for the signed-in user. Its
// temporary token has no row, so admission charges only the user's wallet
// or subscription.
func PlaygroundImageTask(c *gin.Context) {
	if c.GetBool("use_access_token") {
		respondPluginProtocolError(c, http.StatusForbidden, "access_denied", i18n.T(c, i18n.MsgRelayAccessTokenUnsupported))
		return
	}
	userId := c.GetInt("id")
	userCache, err := model.GetUserCache(userId)
	if err != nil {
		respondPluginProtocolError(c, http.StatusInternalServerError, "user_lookup_failed", "Failed to load user")
		return
	}
	userCache.WriteContext(c)
	group := common.GetContextKeyString(c, constant.ContextKeyUsingGroup)
	_ = middleware.SetupContextForToken(c, &model.Token{UserId: userId, Name: "playground-" + group, Group: group})
	CreateImageTask(c)
}

func playgroundRelay(c *gin.Context, relayFormat types.RelayFormat, imageRequest bool) {
	var newAPIError *types.NewAPIError

	defer func() {
		if newAPIError != nil {
			c.JSON(newAPIError.StatusCode, gin.H{
				"error": newAPIError.ToOpenAIError(common.UpstreamAddresses(c)...),
			})
		}
	}()

	useAccessToken := c.GetBool("use_access_token")
	if useAccessToken {
		newAPIError = types.NewError(errors.New(i18n.T(c, i18n.MsgRelayAccessTokenUnsupported)), types.ErrorCodeAccessDenied, types.ErrOptionWithSkipRetry())
		return
	}

	relayInfo, err := relaycommon.GenRelayInfo(c, relayFormat, nil, nil)
	if err != nil {
		newAPIError = types.NewError(err, types.ErrorCodeInvalidRequest, types.ErrOptionWithSkipRetry())
		return
	}

	userId := c.GetInt("id")

	// Write user context to ensure acceptUnsetRatio is available
	userCache, err := model.GetUserCache(userId)
	if err != nil {
		newAPIError = types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
		return
	}
	userCache.WriteContext(c)

	tempToken := &model.Token{
		UserId: userId,
		Name:   fmt.Sprintf("playground-%s", relayInfo.UsingGroup),
		Group:  relayInfo.UsingGroup,
	}
	_ = middleware.SetupContextForToken(c, tempToken)

	if imageRequest {
		RelayTaskPluginEndpoint(c, func(c *gin.Context) {
			Relay(c, relayFormat)
		})
		return
	}
	Relay(c, relayFormat)
}
