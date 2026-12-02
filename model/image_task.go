package model

import (
	"context"
	"crypto/rand"
	"errors"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"gorm.io/gorm"
)

const (
	ImageTaskPlatform constant.TaskPlatform = "image_tasks"

	ImageJobQueued  = "queued"
	ImageJobSending = "sending"
	ImageJobPolling = "polling"
	ImageJobDone    = "done"
)

var (
	ErrImageTaskConflict = errors.New("idempotency key was already used with another request")
	ErrImageTaskQuota    = errors.New("insufficient quota to start the image task")
	ErrImageTaskBatch    = errors.New("image tasks require synchronous quota updates")
	errImageJobLeaseLost = errors.New("image task lease lost")
)

// ImageJob tracks the worker lease separately from the public task and its
// billing snapshot. The shared image task volume holds the body and images.
type ImageJob struct {
	ID                int64
	PublicID          string `gorm:"size:64;not null;uniqueIndex"`
	UserID            int    `gorm:"not null;uniqueIndex:idx_image_jobs_idem,priority:1"`
	DedupeKey         string `gorm:"size:64;not null;uniqueIndex:idx_image_jobs_idem,priority:2"`
	RequestHash       string `gorm:"size:64;not null"`
	State             string `gorm:"size:12;not null;index:idx_image_jobs_ready,priority:1"`
	RunAfter          int64  `gorm:"not null;index:idx_image_jobs_ready,priority:2"`
	LeaseUntil        int64  `gorm:"not null"`
	LeaseOwner        string `gorm:"size:32"`
	Deadline          int64
	DeleteAfter       int64 `gorm:"index"`
	SubscriptionEpoch int64
}

func FindImageTask(ctx context.Context, userID int, publicID string) (*Task, error) {
	var task Task
	err := DB.WithContext(ctx).Where("user_id = ? AND platform = ? AND task_id = ?", userID, ImageTaskPlatform, publicID).First(&task).Error
	return &task, err
}

func FindImageJobByIdempotency(ctx context.Context, userID int, key, hash string) (*ImageJob, error) {
	var job ImageJob
	err := DB.WithContext(ctx).Where("user_id = ? AND dedupe_key = ?", userID, key).First(&job).Error
	if err == nil && job.RequestHash != hash {
		return nil, ErrImageTaskConflict
	}
	return &job, err
}

// EnqueueImageJob reserves the quota and publishes the task in one transaction.
func EnqueueImageJob(ctx context.Context, job *ImageJob, task *Task, preference string) (bool, error) {
	if common.BatchUpdateEnabled {
		return false, ErrImageTaskBatch
	}
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(job).Error; err != nil {
			return err
		}
		if err := reserveImageTaskQuota(tx, job, task, preference); err != nil {
			return err
		}
		if job.SubscriptionEpoch != 0 {
			if err := tx.Model(job).Update("subscription_epoch", job.SubscriptionEpoch).Error; err != nil {
				return err
			}
		}
		return tx.Create(task).Error
	})
	if err != nil {
		if errors.Is(err, ErrImageTaskQuota) {
			return false, err
		}
		existing, lookupErr := FindImageJobByIdempotency(ctx, job.UserID, job.DedupeKey, job.RequestHash)
		if lookupErr == nil {
			job.PublicID = existing.PublicID
			return false, nil
		}
		if errors.Is(lookupErr, ErrImageTaskConflict) {
			return false, lookupErr
		}
		return false, err
	}
	refreshImageTaskQuotaCaches(task, task.Quota)
	return true, nil
}

// ClaimImageJob leases one due task. A queued job can be reclaimed after a
// crash. A sending job can only be resolved, never sent a second time.
func ClaimImageJob(ctx context.Context, now int64, lease time.Duration) (*ImageJob, error) {
	db := DB.WithContext(ctx)
	var ready []ImageJob
	if err := db.Where("state IN ? AND run_after <= ? AND lease_until <= ?", []string{
		ImageJobQueued, ImageJobSending, ImageJobPolling,
	}, now, now).Order("run_after, id").Limit(16).Find(&ready).Error; err != nil {
		return nil, err
	}
	for _, job := range ready {
		owner := rand.Text()
		until := now + int64(lease/time.Second)
		result := db.Model(&ImageJob{}).Where("id = ? AND state = ? AND run_after <= ? AND lease_until <= ?",
			job.ID, job.State, now, now).Updates(map[string]any{"lease_owner": owner, "lease_until": until})
		if result.Error != nil {
			return nil, result.Error
		}
		if result.RowsAffected == 1 {
			job.LeaseOwner, job.LeaseUntil = owner, until
			return &job, nil
		}
	}
	return nil, nil
}

// SetImageJobSending records the point after which a worker may call the
// upstream. An expired worker cannot cross this barrier.
func SetImageJobSending(ctx context.Context, job *ImageJob, task *Task) error {
	start := common.GetTimestamp()
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&ImageJob{}).Where("id = ? AND state = ? AND lease_owner = ? AND lease_until > ?",
			job.ID, ImageJobQueued, job.LeaseOwner, start).Update("state", ImageJobSending)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errImageJobLeaseLost
		}
		result = tx.Model(&Task{}).Where("id = ? AND status = ?", task.ID, TaskStatusQueued).
			Updates(map[string]any{"status": TaskStatusInProgress, "start_time": start, "progress": "10%"})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errImageJobLeaseLost
		}
		return nil
	})
	if err == nil {
		job.State, task.Status, task.StartTime, task.Progress = ImageJobSending, TaskStatusInProgress, start, "10%"
	}
	return err
}

// CommitImageJob updates the public task and adjusts its reservation under the
// same lease. Billable work and refunds each affect balances at most once.
func CommitImageJob(ctx context.Context, job *ImageJob, task *Task, state string, runAfter int64, actual int) (bool, error) {
	terminal := state == ImageJobDone
	reserved := task.Quota
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		now := common.GetTimestamp()
		fields := map[string]any{"state": state, "run_after": runAfter, "lease_owner": "", "lease_until": 0}
		if terminal {
			fields["delete_after"] = job.DeleteAfter
		}
		result := tx.Model(&ImageJob{}).Where("id = ? AND state = ? AND lease_owner = ? AND lease_until > ?",
			job.ID, job.State, job.LeaseOwner, now).Updates(fields)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errImageJobLeaseLost
		}
		if terminal {
			var err error
			actual, err = settleImageTaskQuota(tx, job, task, actual)
			if err != nil {
				return err
			}
		} else {
			actual = reserved
		}
		status := TaskStatusInProgress
		if job.State == ImageJobQueued {
			status = TaskStatusQueued
		}
		result = tx.Model(&Task{}).Where("id = ? AND status = ?", task.ID, status).Updates(map[string]any{
			"status": task.Status, "progress": task.Progress, "private_data": task.PrivateData,
			"fail_reason": task.FailReason, "finish_time": task.FinishTime, "data": task.Data, "quota": actual,
		})
		if result.Error != nil {
			return result.Error
		}
		// An unchanged poll can report zero changed rows on MySQL. The lease
		// update above still makes that round durable.
		if terminal && result.RowsAffected != 1 {
			return errImageJobLeaseLost
		}
		return nil
	})
	if errors.Is(err, errImageJobLeaseLost) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if terminal {
		task.Quota = actual
		refreshImageTaskQuotaCaches(task, actual-reserved)
	}
	return true, nil
}

// CleanImageTaskFiles finds the next expired result without reading any body.
func ExpiredImageJob(ctx context.Context, now int64) (*ImageJob, error) {
	var job ImageJob
	err := DB.WithContext(ctx).Where("delete_after > 0 AND delete_after <= ?", now).Order("delete_after, id").Take(&job).Error
	return &job, err
}

func MarkImageJobFilesDeleted(ctx context.Context, jobID int64) error {
	return DB.WithContext(ctx).Model(&ImageJob{}).Where("id = ?", jobID).Update("delete_after", 0).Error
}
