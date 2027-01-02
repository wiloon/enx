package credit

import (
	"context"
	"errors"
	"fmt"
	"time"

	"enx-api/account/adapters"
	sqlitex "enx-api/schema"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// TypeGrantTrial marks the one-off sign-up trial grant (ADR-048).
const TypeGrantTrial = "GRANT_TRIAL"

// now is the ledger's clock for trial expiry; tests replace it.
var now = time.Now

// UseClock replaces the ledger's clock with clock and returns a function that
// restores the previous one. It exists so tests of callers (which cannot reach
// now) can pin the expiry instant; production code must not call it.
func UseClock(clock func() time.Time) (restore func()) {
	prev := now
	now = clock
	return func() { now = prev }
}

// EffectivePool is the part of an expiring pool that is still spendable: the
// balance (never below zero) until it expires, then nothing. The trial and beta
// pools share it so they agree on the expiry boundary.
func EffectivePool(balance int64, expiresAt *int64, at time.Time) int64 {
	if expiresAt == nil || at.Unix() >= *expiresAt || balance < 0 {
		return 0
	}
	return balance
}

// EffectivePoolSQL is EffectivePool as a SQL expression over the two columns,
// at the time whose Unix seconds are nowSec.
func EffectivePoolSQL(balanceCol, expiresCol string, nowSec int64) string {
	return fmt.Sprintf("(CASE WHEN %s > %d THEN MAX(%s, 0) ELSE 0 END)", expiresCol, nowSec, balanceCol)
}

func effectiveTrial(account sqlitex.CreditAccount, at time.Time) int64 {
	return EffectivePool(account.TrialBalance, account.TrialExpiresAt, at)
}

// poolTotal is the account's total balance: the subscription and top-up
// balances as they stand (either can be negative) plus the spendable trial and
// beta pools.
func poolTotal(account sqlitex.CreditAccount, at time.Time) int64 {
	return account.SubscriptionBalance + account.TopupBalance + effectiveTrial(account, at) + effectiveBeta(account, at)
}

// GrantTrialTx gives userID the sign-up trial inside the caller's
// transaction tx, e.g. the one that creates the user: amount credits that
// expire after ttl, added to whatever the trial pool already holds. Each
// account gets it once in its lifetime -- the ledger row's idempotency key
// is "trial:<userID>" -- so a second call, even after the first trial
// expired or was spent, does nothing. An amount of 0 or less is the
// configured "trials off" switch, not an error.
//
// It is also once per email (ADR-062 Decision 3): emailHMAC is the account's
// email HMAC, and an email in trial_grants -- even one whose account was
// deleted -- gets no second trial. The grant writes that record through tx.
// An empty emailHMAC (no email, or no HMAC key) grants nothing: the rule
// cannot be checked, so it fails closed.
//
// It writes through tx only. granted reports whether this call made the
// grant and is meaningful only when err is nil; on an error the caller
// rolls tx (or its savepoint) back.
func GrantTrialTx(tx *gorm.DB, userID, emailHMAC string, amount int64, ttl time.Duration) (granted bool, err error) {
	return GrantIdentityTrialTx(tx, userID, adapters.TrialIdentityKey{Kind: adapters.TrialIdentityEmail, HMAC: emailHMAC}, amount, ttl)
}

func GrantIdentityTrialTx(tx *gorm.DB, userID string, identity adapters.TrialIdentityKey, amount int64, ttl time.Duration) (bool, error) {
	return grantTrial(tx, userID, identity, amount, ttl, now())
}

func grantTrial(tx *gorm.DB, userID string, identity adapters.TrialIdentityKey, amount int64, ttl time.Duration, at time.Time) (bool, error) {
	if amount <= 0 || identity.HMAC == "" {
		return false, nil
	}
	key := "trial:" + userID
	already, err := eventAlreadyProcessed(tx, key)
	if err != nil || already {
		return false, err
	}

	if err := checkGrantTarget(tx, userID); err != nil {
		return false, err
	}

	nowMs := at.UnixMilli()
	// The record is the guard: of two accounts with one identity, only the one
	// whose insert lands gets the trial. A record this account already owns
	// (the migration's backfill) does not stop it.
	records := adapters.NewTrialGrantRecords(tx)
	ctx := tx.Statement.Context
	inserted, err := records.Record(ctx, identity, userID, at)
	if err != nil {
		return false, err
	}
	if !inserted {
		record, found, err := records.Lookup(ctx, identity)
		if err != nil || !found || record.UserID != userID {
			return false, err
		}
	}

	if err := ensureAccount(tx, userID, nowMs); err != nil {
		return false, err
	}
	// The trial adds to a referral bonus already in the pool and keeps its
	// later expiry (ADR-051 Decision 4); LedgerWrite forfeits an expired
	// leftover before the update.
	var account sqlitex.CreditAccount
	total, err := LedgerWrite(tx, userID, at, func() error {
		if err := tx.Where("user_id = ?", userID).First(&account).Error; err != nil {
			return err
		}
		expires := at.Add(ttl).Unix()
		if account.TrialExpiresAt != nil && *account.TrialExpiresAt > expires {
			expires = *account.TrialExpiresAt
		}
		return tx.Model(&sqlitex.CreditAccount{}).
			Where("user_id = ?", userID).
			Updates(map[string]interface{}{
				"trial_balance":    gorm.Expr("trial_balance + ?", amount),
				"trial_expires_at": expires,
				"updated_at":       nowMs,
			}).Error
	})
	if err != nil {
		return false, err
	}

	return true, insertLedgerRow(tx, sqlitex.CreditTransaction{
		Id:                uuid.New().String(),
		UserId:            userID,
		Type:              TypeGrantTrial,
		Amount:            amount,
		BalanceAfter:      account.TrialBalance + amount,
		TotalBalanceAfter: &total,
		StripeEventId:     &key,
		CreatedAt:         nowMs,
	})
}

// Trial returns userID's spendable trial credit and when it expires; the
// zero time when no trial was ever granted.
func (l *Ledger) Trial(ctx context.Context, userID string) (balance int64, expiresAt time.Time, err error) {
	var account sqlitex.CreditAccount
	err = l.db.WithContext(ctx).Where("user_id = ?", userID).First(&account).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, time.Time{}, nil
	}
	if err != nil {
		return 0, time.Time{}, err
	}
	if account.TrialExpiresAt != nil {
		expiresAt = time.Unix(*account.TrialExpiresAt, 0)
	}
	return effectiveTrial(account, now()), expiresAt, nil
}
