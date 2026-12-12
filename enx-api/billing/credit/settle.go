package credit

import (
	"context"
	"fmt"
	"time"

	"enx-api/utils/sqlitex"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Settle deducts cost credits for a token-metered feature (ADR-012) after
// its AI call has already happened. Unlike Consume it does not check
// affordability: the unexpired trial pool is drawn down first, then the
// unexpired beta pool, then the subscription pool (none below zero, ADR-048
// Decision 4, ADR-123 Decision 4), and whatever cost remains comes out of the
// top-up pool, which is allowed to go negative. The next request's Balance
// pre-check is what then stops the user until they top up. The one exception
// is a trial-only overrun: when the trial pays part of the charge and the
// top-up pool holds nothing, what remains after beta and subscription is
// written off rather than left as debt on an account that never paid
// (ADR-048 Decision 4). The SETTLE row records what was actually taken.
func (l *Ledger) Settle(ctx context.Context, userID, feature string, cost int64) error {
	if cost < 0 {
		return fmt.Errorf("credit: settle cost must not be negative, got %d", cost)
	}
	if cost == 0 {
		return nil
	}

	return l.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		at := now()
		nowMs := at.UnixMilli()
		if err := ensureAccount(tx, userID, nowMs); err != nil {
			return err
		}

		var before sqlitex.CreditAccount
		total, err := LedgerWrite(tx, userID, at, func() error {
			if err := tx.Where("user_id = ?", userID).First(&before).Error; err != nil {
				return err
			}
			return settleUpdate(tx, userID, at, cost)
		})
		if err != nil {
			return err
		}

		var account sqlitex.CreditAccount
		if err := tx.Where("user_id = ?", userID).First(&account).Error; err != nil {
			return err
		}

		return insertLedgerRow(tx, sqlitex.CreditTransaction{
			Id:                uuid.New().String(),
			UserId:            userID,
			Type:              TypeSettle,
			Amount:            total - spendable(before, at),
			BalanceAfter:      account.SubscriptionBalance + account.TopupBalance + effectiveTrial(account, at) + effectiveBeta(account, at),
			TotalBalanceAfter: &total,
			Feature:           feature,
			CreatedAt:         nowMs,
		})
	})
}

// settleUpdate draws cost from userID's pools in place.
func settleUpdate(tx *gorm.DB, userID string, at time.Time, cost int64) error {
	// One atomic UPDATE so the "trial, beta, then subscription, each to zero,
	// top-up absorbs the rest" split holds under concurrency: SQL evaluates
	// every RHS against the row's pre-update values, so two racing Settles
	// can't both decide to take the same credits from a non-negative pool and
	// drive it negative (which the invoice.paid renewal's reset of the
	// subscription pool would then silently forgive). Both numbers spliced in
	// are int64s.
	//   from_trial        = min(effective_trial, cost)
	//   after_trial       = cost - from_trial
	//   from_beta         = min(effective_beta, after_trial)
	//   after_beta        = after_trial - from_beta
	//   from_subscription = min(max(subscription_balance,0), after_beta)
	//   trial_balance        -> trial_balance - from_trial
	//   beta_balance         -> beta_balance - from_beta
	//   subscription_balance -> max(0, subscription_balance - after_beta)
	//   topup_balance        -> topup_balance - (after_beta - from_subscription),
	//                           unchanged when from_trial > 0 and
	//                           topup_balance <= 0 (trial-only write-off)
	nowSec := at.Unix()
	effTrial := fmt.Sprintf("(CASE WHEN trial_expires_at > %d THEN MAX(trial_balance, 0) ELSE 0 END)", nowSec)
	effBeta := fmt.Sprintf("(CASE WHEN beta_expires_at > %d THEN MAX(beta_balance, 0) ELSE 0 END)", nowSec)
	fromTrial := fmt.Sprintf("MIN(%s, %d)", effTrial, cost)
	afterTrial := fmt.Sprintf("(%d - %s)", cost, fromTrial)
	fromBeta := fmt.Sprintf("MIN(%s, %s)", effBeta, afterTrial)
	afterBeta := fmt.Sprintf("(%s - %s)", afterTrial, fromBeta)
	return tx.Model(&sqlitex.CreditAccount{}).
		Where("user_id = ?", userID).
		Updates(map[string]interface{}{
			"topup_balance": gorm.Expr("CASE WHEN " + fromTrial + " > 0 AND topup_balance <= 0 THEN topup_balance " +
				"ELSE topup_balance - (" + afterBeta + " - MIN(MAX(subscription_balance, 0), " + afterBeta + ")) END"),
			"subscription_balance": gorm.Expr("MAX(0, subscription_balance - " + afterBeta + ")"),
			"trial_balance":        gorm.Expr("trial_balance - " + fromTrial),
			"beta_balance":         gorm.Expr("beta_balance - " + fromBeta),
			"updated_at":           at.UnixMilli(),
		}).Error
}

// spendable sums the pools the way Settle draws them, so the difference
// across one Settle is exactly what it took.
func spendable(account sqlitex.CreditAccount, at time.Time) int64 {
	return effectiveTrial(account, at) + effectiveBeta(account, at) + max(account.SubscriptionBalance, 0) + account.TopupBalance
}
