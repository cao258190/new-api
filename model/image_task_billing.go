package model

import (
	"errors"
	"math"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

func reserveImageTaskQuota(tx *gorm.DB, job *ImageJob, task *Task, preference string) error {
	quota := task.Quota
	if quota < 0 || quota > common.MaxQuota {
		return ErrImageTaskQuota
	}
	if quota == 0 {
		return nil
	}
	now := getDBTimestampTx(tx)
	// A dashboard task runs under the signed-in session and has no token row.
	// Like a synchronous dashboard request, only the wallet or subscription
	// funds it; settlement already skips a missing token.
	if task.PrivateData.TokenId > 0 {
		var token Token
		if err := lockForUpdate(tx).Select("id", "status", "expired_time", "unlimited_quota", "remain_quota", "used_quota").
			Where("id = ? AND user_id = ?", task.PrivateData.TokenId, task.UserId).Take(&token).Error; err != nil {
			return err
		}
		if token.Status != common.TokenStatusEnabled || token.ExpiredTime != -1 && token.ExpiredTime <= now ||
			!token.UnlimitedQuota && token.RemainQuota < quota || token.UsedQuota > math.MaxInt-quota {
			return ErrImageTaskQuota
		}
		if err := tx.Model(&token).Updates(map[string]any{
			"remain_quota": gorm.Expr("remain_quota - ?", quota), "used_quota": gorm.Expr("used_quota + ?", quota), "accessed_time": now,
		}).Error; err != nil {
			return err
		}
	}

	preference = common.NormalizeBillingPreference(preference)
	wallet := func() error {
		result := tx.Model(&User{}).Where("id = ? AND status = ? AND quota >= ?", task.UserId, common.UserStatusEnabled, quota).
			Update("quota", gorm.Expr("quota - ?", quota))
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrImageTaskQuota
		}
		task.PrivateData.BillingSource = "wallet"
		return nil
	}
	if preference == "wallet_only" {
		return wallet()
	}
	if preference == "wallet_first" {
		if err := wallet(); !errors.Is(err, ErrImageTaskQuota) {
			return err
		}
	}
	var subscriptions []UserSubscription
	if err := lockForUpdate(tx).Where("user_id = ? AND status = ? AND end_time > ?", task.UserId, "active", now).
		Order("end_time, id").Find(&subscriptions).Error; err != nil {
		return err
	}
	allowWallet := true
	for _, sub := range subscriptions {
		allowWallet = allowWallet && sub.AllowWalletOverflow
		plan, err := getSubscriptionPlanByIdTx(tx, sub.PlanId)
		if err != nil {
			return err
		}
		if err := maybeResetUserSubscriptionWithPlanTx(tx, &sub, plan, now); err != nil {
			return err
		}
		amount := int64(quota)
		if sub.AmountUsed > math.MaxInt64-amount || sub.AmountTotal > 0 && sub.AmountTotal-sub.AmountUsed < amount {
			continue
		}
		sub.AmountUsed += amount
		if err := tx.Model(&sub).Update("amount_used", sub.AmountUsed).Error; err != nil {
			return err
		}
		task.PrivateData.BillingSource = "subscription"
		task.PrivateData.SubscriptionId = sub.Id
		job.SubscriptionEpoch = sub.LastResetTime
		return nil
	}
	if preference == "subscription_first" && allowWallet {
		return wallet()
	}
	return ErrImageTaskQuota
}

func settleImageTaskQuota(tx *gorm.DB, job *ImageJob, task *Task, actual int) (int, error) {
	if task.Status != TaskStatusSuccess {
		actual = 0
	}
	if actual < 0 || actual > common.MaxQuota {
		actual = task.Quota
	}
	reserved := task.Quota
	delta := actual - reserved
	if delta == 0 {
		return actual, nil
	}
	// Admission locks the token before its funding source. Take the locks in
	// the same order when settling jobs that may share this token.
	var token Token
	tokenErr := lockForUpdate(tx).Unscoped().Select("id", "remain_quota", "used_quota").
		Where("id = ? AND user_id = ?", task.PrivateData.TokenId, task.UserId).Take(&token).Error
	if tokenErr != nil && !errors.Is(tokenErr, gorm.ErrRecordNotFound) {
		return 0, tokenErr
	}
	if tokenErr == nil && delta > 0 && (token.UsedQuota > math.MaxInt-delta || token.RemainQuota < math.MinInt+delta) {
		return reserved, nil
	}
	switch task.PrivateData.BillingSource {
	case "wallet":
		query := tx.Unscoped().Model(&User{}).Where("id = ?", task.UserId)
		if delta < 0 {
			// A top-up may have brought the balance to the wallet limit after
			// admission. Credit as much of the reservation as it can hold.
			if err := query.Update("quota", gorm.Expr("CASE WHEN quota > ? THEN ? ELSE quota - ? END",
				common.MaxWalletQuota+delta, common.MaxWalletQuota, delta)).Error; err != nil {
				return 0, err
			}
		} else if err := query.Update("quota", gorm.Expr("quota - ?", delta)).Error; err != nil {
			return 0, err
		}
	case "subscription":
		var sub UserSubscription
		err := lockForUpdate(tx).Where("id = ? AND user_id = ?", task.PrivateData.SubscriptionId, task.UserId).Take(&sub).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return 0, err
		}
		if err != nil || sub.LastResetTime != job.SubscriptionEpoch || sub.AmountUsed < int64(reserved) {
			// The old period has already closed. Never move its reservation
			// into the new period, even for completed or refunded jobs.
			if delta > 0 {
				return reserved, nil
			}
		} else if delta > 0 && (sub.AmountUsed > math.MaxInt64-int64(delta) ||
			sub.AmountTotal > 0 && sub.AmountTotal-sub.AmountUsed < int64(delta)) {
			return reserved, nil
		} else if err := tx.Model(&sub).Update("amount_used", gorm.Expr("amount_used + ?", delta)).Error; err != nil {
			return 0, err
		}
	default:
		// A zero-price request can never create a new funding source during
		// completion. Its pricing must reserve a positive amount to adjust.
		return reserved, nil
	}
	if tokenErr == nil {
		if err := tx.Unscoped().Model(&token).Updates(map[string]any{
			"remain_quota": gorm.Expr("remain_quota - ?", delta),
			"used_quota":   gorm.Expr("used_quota + ?", delta),
		}).Error; err != nil {
			return 0, err
		}
	}
	return actual, nil
}

func refreshImageTaskQuotaCaches(task *Task, charge int) {
	if !common.RedisEnabled || charge == 0 {
		return
	}
	if task.PrivateData.BillingSource == "wallet" {
		if err := invalidateUserCache(task.UserId); err != nil {
			common.SysError(common.LogText("failed to refresh image task wallet cache: %v", err))
		}
	}
	var token Token
	if err := DB.Unscoped().Select("id", commonKeyCol).First(&token, task.PrivateData.TokenId).Error; err == nil {
		if err := invalidateTokenCacheForMutation(token.Key); err != nil {
			common.SysError(common.LogText("failed to refresh image task token cache: %v", err))
		}
	}
}
