package credit

import (
	"fmt"
	"time"

	sqlitex "enx-api/schema"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// TypeGrantBeta marks the join credits of a closed-beta membership (ADR-102
// Decision 3). Like GRANT_ADMIN it is not a paid grant: the ADR-049 clawback
// and ADR-051 first-payment rewards ignore it.
const TypeGrantBeta = "GRANT_BETA"

func effectiveBeta(account sqlitex.CreditAccount, at time.Time) int64 {
	return EffectivePool(account.BetaBalance, account.BetaExpiresAt, at)
}

// GrantBetaTx adds amount to userID's pool inside the caller's transaction tx,
// the one that creates membershipID, and writes the GRANT_BETA row with note
// (the program name). Without an expiry (nil) the credits go to the
// non-expiring top-up pool. With one they go to the beta pool: added to an
// unexpired beta balance, whose expiry becomes the later of the two (ADR-123
// Decision 4; LedgerWrite forfeits an expired leftover first). The row's
// balance_after is the destination pool's balance. The row's idempotency key is
// "beta:<membershipID>", so a repeated call does nothing. A user that is gone
// or being deleted fails the grant (ErrNoUser, ErrDeletionInProgress) and the
// caller rolls tx back. Returns the beta pool expiry in Unix seconds for an
// expiring grant, and nil for a top-up or a grant already processed.
func GrantBetaTx(tx *gorm.DB, userID string, membershipID, amount int64, note string, at time.Time, expiresAt *time.Time) (*int64, error) {
	if amount <= 0 {
		return nil, fmt.Errorf("credit: GrantBetaTx amount must be positive, got %d", amount)
	}
	key := fmt.Sprintf("beta:%d", membershipID)
	if done, err := eventAlreadyProcessed(tx, key); err != nil || done {
		return nil, err
	}
	if err := checkGrantTarget(tx, userID); err != nil {
		return nil, err
	}
	nowMs := at.UnixMilli()
	if err := ensureAccount(tx, userID, nowMs); err != nil {
		return nil, err
	}
	var account sqlitex.CreditAccount
	total, err := LedgerWrite(tx, userID, at, func() error {
		if expiresAt == nil {
			return tx.Model(&sqlitex.CreditAccount{}).
				Where("user_id = ?", userID).
				Updates(map[string]interface{}{
					"topup_balance": gorm.Expr("topup_balance + ?", amount),
					"updated_at":    nowMs,
				}).Error
		}
		if err := tx.Where("user_id = ?", userID).First(&account).Error; err != nil {
			return err
		}
		expires := expiresAt.Unix()
		// Only a pool that still holds credits keeps its later expiry; a spent
		// one takes the new grant's.
		if account.BetaExpiresAt != nil && account.BetaBalance > 0 && *account.BetaExpiresAt > expires {
			expires = *account.BetaExpiresAt
		}
		return tx.Model(&sqlitex.CreditAccount{}).
			Where("user_id = ?", userID).
			Updates(map[string]interface{}{
				"beta_balance":    gorm.Expr("beta_balance + ?", amount),
				"beta_expires_at": expires,
				"updated_at":      nowMs,
			}).Error
	})
	if err != nil {
		return nil, err
	}
	if err := tx.Where("user_id = ?", userID).First(&account).Error; err != nil {
		return nil, err
	}
	var effectiveExpiry *int64
	balanceAfter := account.TopupBalance
	if expiresAt != nil {
		balanceAfter = account.BetaBalance
		effectiveExpiry = account.BetaExpiresAt
	}
	if err := insertLedgerRow(tx, sqlitex.CreditTransaction{
		Id:                uuid.New().String(),
		UserId:            userID,
		Type:              TypeGrantBeta,
		Amount:            amount,
		BalanceAfter:      balanceAfter,
		TotalBalanceAfter: &total,
		StripeEventId:     &key,
		Note:              note,
		CreatedAt:         nowMs,
	}); err != nil {
		return nil, err
	}
	return effectiveExpiry, nil
}
