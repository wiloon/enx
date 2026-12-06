package credit

import (
	"context"
	"errors"
	"time"

	"enx-api/utils/sqlitex"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// TypeGrantTrial marks the one-off sign-up trial grant (ADR-048).
const TypeGrantTrial = "GRANT_TRIAL"

// now is the ledger's clock for trial expiry; tests replace it.
var now = time.Now

// effectiveTrial is the part of the trial pool that is still spendable: the
// balance (never below zero) until it expires, then nothing.
func effectiveTrial(account sqlitex.CreditAccount, at time.Time) int64 {
	if account.TrialExpiresAt == nil || at.Unix() >= *account.TrialExpiresAt || account.TrialBalance < 0 {
		return 0
	}
	return account.TrialBalance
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
	return grantTrial(tx, userID, emailHMAC, amount, ttl, now())
}

// grantTrial is GrantTrialTx at the time at.
func grantTrial(tx *gorm.DB, userID, emailHMAC string, amount int64, ttl time.Duration, at time.Time) (bool, error) {
	if amount <= 0 || emailHMAC == "" {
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
	// The record is the guard: of two accounts with one email, only the one
	// whose insert lands gets the trial. A record this account already owns
	// (the migration's backfill) does not stop it.
	res := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&sqlitex.TrialGrant{
		EmailHmac: emailHMAC, UserId: userID, GrantedAt: nowMs,
	})
	if res.Error != nil {
		return false, res.Error
	}
	if res.RowsAffected == 0 {
		var owner int64
		if err := tx.Model(&sqlitex.TrialGrant{}).
			Where("email_hmac = ? AND user_id = ?", emailHMAC, userID).Count(&owner).Error; err != nil || owner == 0 {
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

// expireTrial zeroes a trial pool that has expired with credits left and
// records the forfeit as an EXPIRE row; expired reports whether it did. The
// UPDATE is conditional on the balance just read, so of two racing writers
// only one writes the row. A user with no credit account has nothing to
// expire.
func expireTrial(tx *gorm.DB, userID string, at time.Time) (expired bool, err error) {
	account, found, err := findAccount(tx, userID)
	if err != nil || !found {
		return false, err
	}
	if account.TrialExpiresAt == nil || at.Unix() < *account.TrialExpiresAt || account.TrialBalance <= 0 {
		return false, nil
	}
	res := tx.Model(&sqlitex.CreditAccount{}).
		Where("user_id = ? AND trial_balance = ?", userID, account.TrialBalance).
		Update("trial_balance", 0)
	if res.Error != nil || res.RowsAffected == 0 {
		return false, res.Error
	}
	total, err := totalBalance(tx, userID, at)
	if err != nil {
		return false, err
	}
	return true, insertLedgerRow(tx, sqlitex.CreditTransaction{
		Id:                uuid.New().String(),
		UserId:            userID,
		Type:              TypeExpire,
		Amount:            -account.TrialBalance,
		BalanceAfter:      0,
		TotalBalanceAfter: &total,
		Feature:           "trial",
		CreatedAt:         at.UnixMilli(),
	})
}
