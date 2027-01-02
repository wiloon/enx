package credit

import (
	"fmt"
	"time"

	sqlitex "enx-api/schema"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// FeatureSubscription marks an EXPIRE row that forfeits a subscription
// pool's credits, apart from the trial and beta pools (ADR-063 Decision 8,
// ADR-101).
const FeatureSubscription = "subscription"

// SubscriptionExpiry is the ledger metadata of one subscription-pool forfeit.
// The zero value records the row with no idempotency key and no note: a
// renewal's leftover, which must stay free of the subscription-end key so a
// later period can forfeit again (ADR-063 Decision 8). Ending a subscription
// sets Key and Note so a replay of that subscription does not forfeit twice
// (ADR-101).
type SubscriptionExpiry struct {
	// Key, when set, is stored on the row's stripe_event_id. A row that
	// already holds it in tx is not written again.
	Key string
	// Note is copied onto the row. Empty stays blank.
	Note string
}

// ExpireSubscriptionBalanceTx zeroes userID's positive subscription_balance
// inside tx and writes one EXPIRE ledger row with feature "subscription".
// It never creates a credit_accounts row and does not change pool provenance
// (pool_grant_id, period_end) or the top-up, trial and beta pools.
// expired reports whether a positive balance was zeroed and recorded.
func ExpireSubscriptionBalanceTx(tx *gorm.DB, userID string, at time.Time, expiry SubscriptionExpiry) (expired bool, err error) {
	if userID == "" {
		return false, nil
	}
	if expiry.Key != "" {
		already, err := eventAlreadyProcessed(tx, expiry.Key)
		if err != nil || already {
			return false, err
		}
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
			return fmt.Errorf("credit: expire subscription balance of %s: %w", userID, res.Error)
		}
		updated = res.RowsAffected > 0
		return nil
	})
	if err != nil || !updated {
		return false, err
	}
	var eventID *string
	if expiry.Key != "" {
		eventID = &expiry.Key
	}
	if err := insertLedgerRow(tx, sqlitex.CreditTransaction{
		Id:                uuid.New().String(),
		UserId:            userID,
		Type:              TypeExpire,
		Amount:            -balance,
		BalanceAfter:      0,
		TotalBalanceAfter: &total,
		StripeEventId:     eventID,
		Feature:           FeatureSubscription,
		Note:              expiry.Note,
		CreatedAt:         nowMs,
	}); err != nil {
		return false, fmt.Errorf("credit: record subscription balance expiry of %s: %w", userID, err)
	}
	return true, nil
}

// ExpireSubscriptionPoolTx zeroes userID's positive subscription_balance
// inside tx when subscriptionID ends. It calls ExpireSubscriptionBalanceTx
// with the business key "subscription-expire:<subscriptionID>" and a note
// naming that subscription. An empty user or subscription id records nothing.
func ExpireSubscriptionPoolTx(tx *gorm.DB, userID, subscriptionID string, at time.Time) (bool, error) {
	if userID == "" || subscriptionID == "" {
		return false, nil
	}
	return ExpireSubscriptionBalanceTx(tx, userID, at, SubscriptionExpiry{
		Key:  "subscription-expire:" + subscriptionID,
		Note: "Stripe subscription " + subscriptionID + " ended",
	})
}
