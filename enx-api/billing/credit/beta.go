package credit

import (
	"fmt"
	"time"

	"enx-api/utils/sqlitex"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// TypeGrantBeta marks the join credits of a closed-beta membership (ADR-102
// Decision 3). Like GRANT_ADMIN it is not a paid grant: the ADR-049 clawback
// and ADR-051 first-payment rewards ignore it.
const TypeGrantBeta = "GRANT_BETA"

// GrantBetaTx adds amount to userID's non-expiring top-up pool inside the
// caller's transaction tx, the one that creates membershipID, and writes the
// GRANT_BETA row with note (the program name). The row's idempotency key is
// "beta:<membershipID>", so a repeated call does nothing. A user that is gone
// or being deleted fails the grant (ErrNoUser, ErrDeletionInProgress) and the
// caller rolls tx back.
func GrantBetaTx(tx *gorm.DB, userID string, membershipID, amount int64, note string, at time.Time) error {
	if amount <= 0 {
		return fmt.Errorf("credit: GrantBetaTx amount must be positive, got %d", amount)
	}
	key := fmt.Sprintf("beta:%d", membershipID)
	if done, err := eventAlreadyProcessed(tx, key); err != nil || done {
		return err
	}
	if err := checkGrantTarget(tx, userID); err != nil {
		return err
	}
	nowMs := at.UnixMilli()
	if err := ensureAccount(tx, userID, nowMs); err != nil {
		return err
	}
	total, err := LedgerWrite(tx, userID, at, func() error {
		return tx.Model(&sqlitex.CreditAccount{}).
			Where("user_id = ?", userID).
			Updates(map[string]interface{}{
				"topup_balance": gorm.Expr("topup_balance + ?", amount),
				"updated_at":    nowMs,
			}).Error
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
		Type:              TypeGrantBeta,
		Amount:            amount,
		BalanceAfter:      account.TopupBalance,
		TotalBalanceAfter: &total,
		StripeEventId:     &key,
		Note:              note,
		CreatedAt:         nowMs,
	})
}
