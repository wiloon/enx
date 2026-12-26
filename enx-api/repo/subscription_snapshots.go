package repo

import (
	"context"
	"fmt"
	"time"

	"enx-api/billing/acceptance"
	"enx-api/billing/credit"
	"enx-api/billing/snapshot"
	"enx-api/billing/webhookevent"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

// SubscriptionSnapshots is snapshot.Store over the subscriptions rows, owner
// state and pool provenance (ADR-067 §积分随 Stripe 事件调整, amended by
// ADR-101). ApplySnapshot writes what it decides.
type SubscriptionSnapshots struct{}

var _ snapshot.Store = SubscriptionSnapshots{}

// Subscription reads whether ENX has subscriptionID's row, its owner and its version.
func (SubscriptionSnapshots) Subscription(ctx context.Context, subscriptionID string) (snapshot.Subscription, error) {
	var rows []struct {
		UserID  *string
		Version int64
	}
	if err := sqlitex.DB.WithContext(ctx).Raw("SELECT `user_id`, `version` FROM `subscriptions` WHERE `stripe_subscription_id` = ?",
		subscriptionID).Scan(&rows).Error; err != nil {
		return snapshot.Subscription{}, fmt.Errorf("read subscription snapshot: %w", err)
	}
	if len(rows) == 0 {
		return snapshot.Subscription{}, nil
	}
	return snapshot.Subscription{Known: true, OwnerUserID: deref(rows[0].UserID), Version: rows[0].Version}, nil
}

// Owner reads userID's accepted subscription, billing revision, deletion
// state, subscription balance and pool provenance in one read transaction.
// A user with no users row and no gate was deleted before the gate existed,
// which reads as DeletionCompleted.
func (SubscriptionSnapshots) Owner(ctx context.Context, userID string) (snapshot.Owner, error) {
	var o snapshot.Owner
	err := sqlitex.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		s, err := readOwnerPoolState(tx, userID)
		if err != nil {
			return err
		}
		acceptedID, err := acceptedPointer(tx, userID)
		if err != nil {
			return err
		}
		o = snapshot.Owner{
			AcceptedID:          acceptedID,
			Revision:            s.Revision,
			Deletion:            s.Deletion,
			Pool:                s.Pool,
			SubscriptionBalance: s.SubscriptionBalance,
		}
		return nil
	})
	if err != nil {
		return snapshot.Owner{}, fmt.Errorf("read snapshot owner %s: %w", userID, err)
	}
	return o, nil
}

// ApplyWebhookEffects is the EffectApplier the webhook event worker's
// TaskStore commits a handled event's effects with. It applies a Checkout's
// first-payment handoff only through WebhookEffects, which carries the
// referral terms.
func ApplyWebhookEffects(tx *gorm.DB, scope webhookevent.Scope, effects webhookevent.Effects) error {
	return WebhookEffects{}.Apply(tx, scope, effects)
}

// ApplySnapshot writes e inside tx: the snapshot columns of a row still at
// e.Version, moving its version on, or a new row with no owner and no
// classification where e observed none. When e.Expire is set, it also
// validates the observed owner revision, accepted pointer and deletion state
// before writing, expires the positive subscription pool (ADR-101), and
// advances the owner's billing revision once for the status change and/or
// credit write. A row or owner that moved on is snapshot.ErrStale, with
// nothing written. The owner, Customer, classification and conflict
// investigation are never touched.
func ApplySnapshot(tx *gorm.DB, e snapshot.Effects) error {
	return applySnapshotAt(tx, e, time.Now())
}

func applySnapshotAt(tx *gorm.DB, e snapshot.Effects, at time.Time) error {
	if !e.Known {
		return insertSnapshot(tx, e, at)
	}
	var rows []struct {
		UserID  *string
		Status  string
		Version int64
	}
	if err := tx.Raw("SELECT `user_id`, `status`, `version` FROM `subscriptions` WHERE `stripe_subscription_id` = ?",
		e.SubscriptionID).Scan(&rows).Error; err != nil {
		return fmt.Errorf("read subscription snapshot: %w", err)
	}
	if len(rows) == 0 || rows[0].Version != e.Version {
		return snapshot.ErrStale
	}
	owner := deref(rows[0].UserID)
	if e.Expire != nil {
		if err := validateSnapshotExpiryOwner(tx, owner, *e.Expire); err != nil {
			return err
		}
	}
	s := e.State
	res := tx.Exec("UPDATE `subscriptions` SET `status` = ?, `plan` = ?, `price_id` = ?, `current_period_end` = ?, "+
		"`cancel_at_period_end` = ?, `cancel_at` = ?, `pending_update` = ?, `has_schedule` = ?, "+
		"`version` = `version` + 1, `updated_at` = ? "+
		"WHERE `stripe_subscription_id` = ? AND `version` = ?",
		s.Status, e.Tier, e.PriceID, s.CurrentPeriodEnd, s.CancelAtPeriodEnd, s.CancelAt, s.PendingUpdate, s.HasSchedule,
		at.UnixMilli(), e.SubscriptionID, e.Version)
	if res.Error != nil {
		return fmt.Errorf("save subscription snapshot: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return snapshot.ErrStale
	}
	expired := false
	if e.Expire != nil {
		var err error
		expired, err = credit.ExpireSubscriptionPoolTx(tx, owner, e.SubscriptionID, at)
		if err != nil {
			return err
		}
	}
	if owner != "" && (rows[0].Status != s.Status || expired) {
		if e.Expire != nil {
			res := tx.Exec("UPDATE `users` SET `billing_version` = `billing_version` + 1 "+
				"WHERE `id` = ? AND `billing_version` = ? AND COALESCE(`accepted_subscription_id`, '') = ?",
				owner, e.Expire.Revision, e.Expire.AcceptedID)
			if res.Error != nil {
				return fmt.Errorf("move billing revision on: %w", res.Error)
			}
			if res.RowsAffected == 0 {
				return snapshot.ErrStale
			}
		} else {
			if err := tx.Exec("UPDATE `users` SET `billing_version` = `billing_version` + 1 WHERE `id` = ?", owner).Error; err != nil {
				return fmt.Errorf("move billing revision on: %w", err)
			}
		}
	}
	return nil
}

func validateSnapshotExpiryOwner(tx *gorm.DB, owner string, exp snapshot.PoolExpiry) error {
	if owner == "" || owner != exp.UserID {
		return snapshot.ErrStale
	}
	revision, userExists, err := billingRevision(tx, owner)
	if err != nil {
		return err
	}
	pointer, err := acceptedPointer(tx, owner)
	if err != nil {
		return err
	}
	deletion, err := deletionState(tx, owner)
	if err != nil {
		return err
	}
	if !userExists || deletion != acceptance.NoDeletion || revision != exp.Revision || pointer != exp.AcceptedID {
		return snapshot.ErrStale
	}
	return nil
}

func insertSnapshot(tx *gorm.DB, e snapshot.Effects, at time.Time) error {
	s := e.State
	now := at.UnixMilli()
	res := tx.Exec("INSERT INTO `subscriptions` (`stripe_subscription_id`, `user_id`, `stripe_customer_id`, `status`, `plan`, "+
		"`price_id`, `current_period_end`, `cancel_at_period_end`, `cancel_at`, `pending_update`, `has_schedule`, "+
		"`created_at`, `updated_at`) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "+
		"ON CONFLICT (`stripe_subscription_id`) DO NOTHING",
		e.SubscriptionID, e.CustomerID, s.Status, e.Tier, e.PriceID, s.CurrentPeriodEnd,
		s.CancelAtPeriodEnd, s.CancelAt, s.PendingUpdate, s.HasSchedule, now, now)
	if res.Error != nil {
		return fmt.Errorf("create subscription snapshot: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return snapshot.ErrStale
	}
	return nil
}
