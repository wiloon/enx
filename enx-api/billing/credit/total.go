package credit

import (
	"context"
	"errors"
	"fmt"
	"time"

	sqlitex "enx-api/schema"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// expiringPool describes a pool with its own expiry: the account columns and
// the EXPIRE row's feature (ADR-063 Decision 7, ADR-123 Decision 4).
type expiringPool struct {
	feature    string
	balanceCol string
	balance    func(sqlitex.CreditAccount) int64
	expiresAt  func(sqlitex.CreditAccount) *int64
}

var (
	trialPool = expiringPool{
		feature:    "trial",
		balanceCol: "trial_balance",
		balance:    func(a sqlitex.CreditAccount) int64 { return a.TrialBalance },
		expiresAt:  func(a sqlitex.CreditAccount) *int64 { return a.TrialExpiresAt },
	}
	betaPool = expiringPool{
		feature:    "beta",
		balanceCol: "beta_balance",
		balance:    func(a sqlitex.CreditAccount) int64 { return a.BetaBalance },
		expiresAt:  func(a sqlitex.CreditAccount) *int64 { return a.BetaExpiresAt },
	}
)

// expireAccount forfeits userID's expired pools, trial then beta, each with
// its own EXPIRE row; it returns how many it forfeited.
func expireAccount(tx *gorm.DB, userID string, at time.Time) (int, error) {
	forfeited := 0
	for _, pool := range []expiringPool{trialPool, betaPool} {
		expired, err := expirePool(tx, userID, at, pool)
		if err != nil {
			return forfeited, err
		}
		if expired {
			forfeited++
		}
	}
	return forfeited, nil
}

// expirePool zeroes a pool that has expired with credits left and records
// the forfeit as an EXPIRE row; expired reports whether it did. The UPDATE is
// conditional on the balance just read, so of two racing writers only one
// writes the row. The row's total is the previous total minus this pool's
// forfeit: the stored balances after zeroing it, so a pool still waiting for
// its own row counts at its stored value. A user with no credit account has
// nothing to expire.
func expirePool(tx *gorm.DB, userID string, at time.Time, pool expiringPool) (expired bool, err error) {
	account, found, err := findAccount(tx, userID)
	if err != nil || !found {
		return false, err
	}
	balance := pool.balance(account)
	expires := pool.expiresAt(account)
	if expires == nil || at.Unix() < *expires || balance <= 0 {
		return false, nil
	}
	res := tx.Model(&sqlitex.CreditAccount{}).
		Where("user_id = ? AND "+pool.balanceCol+" = ?", userID, balance).
		Update(pool.balanceCol, 0)
	if res.Error != nil || res.RowsAffected == 0 {
		return false, res.Error
	}
	after, _, err := findAccount(tx, userID)
	if err != nil {
		return false, err
	}
	total := max(after.SubscriptionBalance, 0) + after.TopupBalance + max(after.TrialBalance, 0) + max(after.BetaBalance, 0)
	return true, insertLedgerRow(tx, sqlitex.CreditTransaction{
		Id:                uuid.New().String(),
		UserId:            userID,
		Type:              TypeExpire,
		Amount:            -balance,
		BalanceAfter:      0,
		TotalBalanceAfter: &total,
		Feature:           pool.feature,
		CreatedAt:         at.UnixMilli(),
	})
}

// LedgerWrite runs one ledger write's balance update for userID inside tx
// and returns the total_balance_after its row records (ADR-063 Decisions 7
// and 9). It first forfeits the expired trial and beta pools, writing their
// EXPIRE rows, so the write's own row never starts from a total the ledger
// has not explained; then it runs update; then it reads the account back.
// Every ledger writer, here and in repo, goes through it. A user with no
// credit account has nothing to forfeit and a total of 0.
func LedgerWrite(tx *gorm.DB, userID string, at time.Time, update func() error) (int64, error) {
	if _, err := expireAccount(tx, userID, at); err != nil {
		return 0, err
	}
	if err := update(); err != nil {
		return 0, err
	}
	return totalBalance(tx, userID, at)
}

// totalBalance is userID's spendable total, summed the way Settle draws the
// pools; 0 when the user has no credit account.
func totalBalance(tx *gorm.DB, userID string, at time.Time) (int64, error) {
	account, found, err := findAccount(tx, userID)
	if err != nil || !found {
		return 0, err
	}
	return spendable(account, at), nil
}

func findAccount(tx *gorm.DB, userID string) (sqlitex.CreditAccount, bool, error) {
	var accounts []sqlitex.CreditAccount
	if err := tx.Where("user_id = ?", userID).Limit(1).Find(&accounts).Error; err != nil {
		return sqlitex.CreditAccount{}, false, err
	}
	if len(accounts) == 0 {
		return sqlitex.CreditAccount{}, false, nil
	}
	return accounts[0], true, nil
}

// TrialSweep is the outcome of one ExpireTrials run.
type TrialSweep struct {
	// Expired counts the trial and beta pools forfeited.
	Expired int
	// Errors holds one error per account left for the next run.
	Errors []error
}

// ExpireTrials forfeits every trial or beta pool that has expired with
// credits left, each account in its own transaction, so the ledger records the expiry within one
// run of it rather than at the user's next write (ADR-063 Decision 10). An
// account a deletion fences is skipped, as grants skip it. One failed
// account does not stop the others; the next run retries it.
func (l *Ledger) ExpireTrials(ctx context.Context) (TrialSweep, error) {
	at := now()
	var userIDs []string
	if err := l.db.WithContext(ctx).Model(&sqlitex.CreditAccount{}).
		Where("(trial_expires_at <= ? AND trial_balance > 0) OR (beta_expires_at <= ? AND beta_balance > 0)", at.Unix(), at.Unix()).
		Order("user_id").Pluck("user_id", &userIDs).Error; err != nil {
		return TrialSweep{}, fmt.Errorf("credit: list expired trials: %w", err)
	}
	var run TrialSweep
	for _, userID := range userIDs {
		if err := ctx.Err(); err != nil {
			return run, err
		}
		expired := 0
		err := l.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			if err := checkGrantTarget(tx, userID); err != nil {
				return err
			}
			var err error
			expired, err = expireAccount(tx, userID, at)
			return err
		})
		if err != nil && ctx.Err() != nil {
			// Shutdown interrupted this row; SQLite may not wrap
			// context.Canceled. It stays due for the next run.
			return run, ctx.Err()
		}
		switch {
		case errors.Is(err, ErrNoUser), errors.Is(err, ErrDeletionInProgress):
		case err != nil:
			run.Errors = append(run.Errors, fmt.Errorf("credit: expire trial of %s: %w", userID, err))
		default:
			run.Expired += expired
		}
	}
	return run, nil
}
