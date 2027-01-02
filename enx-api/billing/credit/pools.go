package credit

import (
	"context"
	"errors"
	"time"

	sqlitex "enx-api/schema"

	"gorm.io/gorm"
)

// PoolSet is one credit_accounts read: the pools at their effective values
// and the expiries the account carries.
type PoolSet struct {
	Subscription, Topup int64
	// Trial and Beta are spendable credit: 0 once the pool has expired.
	Trial, Beta int64
	// TrialExpiresAt is the zero time when no trial was ever granted.
	TrialExpiresAt time.Time
	// BetaExpiresAt is the zero time when there is no unexpired beta pool.
	BetaExpiresAt time.Time
}

// PoolSet returns the credit pools for /billing/me from one credit_accounts
// read (ADR-052 Decision 2b). The trial and beta pools are at their effective
// values (ADR-048 Decision 8, ADR-123 Decision 4). A missing row is zeros
// with no error; any other read error is returned.
func (l *Ledger) PoolSet(ctx context.Context, userID string) (PoolSet, error) {
	var account sqlitex.CreditAccount
	err := l.db.WithContext(ctx).Where("user_id = ?", userID).First(&account).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return PoolSet{}, nil
	}
	if err != nil {
		return PoolSet{}, err
	}
	at := now()
	set := PoolSet{
		Subscription: account.SubscriptionBalance,
		Topup:        account.TopupBalance,
		Trial:        effectiveTrial(account, at),
		Beta:         effectiveBeta(account, at),
	}
	if account.TrialExpiresAt != nil {
		set.TrialExpiresAt = time.Unix(*account.TrialExpiresAt, 0)
	}
	if account.BetaExpiresAt != nil && at.Unix() < *account.BetaExpiresAt {
		set.BetaExpiresAt = time.Unix(*account.BetaExpiresAt, 0)
	}
	return set, nil
}

// Pools returns the subscription, top-up and trial pools; see PoolSet.
func (l *Ledger) Pools(ctx context.Context, userID string) (subscription, topup, trial int64, expiresAt time.Time, err error) {
	set, err := l.PoolSet(ctx, userID)
	return set.Subscription, set.Topup, set.Trial, set.TrialExpiresAt, err
}
