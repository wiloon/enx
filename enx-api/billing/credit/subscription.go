package credit

import (
	"fmt"
	"time"

	"enx-api/utils/sqlitex"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// FeatureSubscription marks an EXPIRE row that forfeits a subscription
// pool's credits, apart from the trial and beta pools (ADR-063 Decision 8,
// ADR-101).
const FeatureSubscription = "subscription"

// ExpireSubscriptionPoolTx zeroes userID's positive subscription_balance
// inside tx when subscriptionID ends, and writes one EXPIRE ledger row
// with feature "subscription" and subscriptionID in its note (ADR-101).
// It guards against duplicates with the subscription business key
// "subscription-expire:<subscriptionID>" checked in the same transaction.
// It never creates a credit_accounts row and leaves pool provenance and
// the top-up, trial and beta pools untouched. expired reports whether a
// positive balance was zeroed and recorded.
func ExpireSubscriptionPoolTx(tx *gorm.DB, userID, subscriptionID string, at time.Time) (expired bool, err error) {
	if userID == "" || subscriptionID == "" {
		return false, nil
	}
	key := "subscription-expire:" + subscriptionID
	already, err := eventAlreadyProcessed(tx, key)
	if err != nil || already {
		return false, err
	}
	account, found, err := findAccount(tx, userID)
	if err != nil || !found || account.SubscriptionBalance <= 0 {
		return false, err
	}
	balance := account.SubscriptionBalance
	nowMs := at.UnixMilli()
	var updated bool
	total, err := LedgerWrite(tx, userID, at, func() error {
		res := tx.Model(&sqlitex.CreditAccount{}).
			Where("user_id = ? AND subscription_balance = ?", userID, balance).
			Updates(map[string]any{
				"subscription_balance": 0,
				"updated_at":           nowMs,
			})
		if res.Error != nil {
			return fmt.Errorf("credit: expire subscription pool of %s: %w", userID, res.Error)
		}
		updated = res.RowsAffected > 0
		return nil
	})
	if err != nil || !updated {
		return false, err
	}
	if err := insertLedgerRow(tx, sqlitex.CreditTransaction{
		Id:                uuid.New().String(),
		UserId:            userID,
		Type:              TypeExpire,
		Amount:            -balance,
		BalanceAfter:      0,
		TotalBalanceAfter: &total,
		StripeEventId:     &key,
		Feature:           FeatureSubscription,
		Note:              "Stripe subscription " + subscriptionID + " ended",
		CreatedAt:         nowMs,
	}); err != nil {
		return false, fmt.Errorf("credit: record subscription pool expiry of %s: %w", userID, err)
	}
	return true, nil
}
