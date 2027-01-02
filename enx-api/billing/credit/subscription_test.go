package credit

import (
	"strings"
	"testing"
	"time"

	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func expireSubscriptionInTx(t *testing.T, db *gorm.DB, userID, subscriptionID string, at time.Time) bool {
	t.Helper()
	var expired bool
	if err := db.Transaction(func(tx *gorm.DB) error {
		var err error
		expired, err = ExpireSubscriptionPoolTx(tx, userID, subscriptionID, at)
		return err
	}); err != nil {
		t.Fatalf("ExpireSubscriptionPoolTx: %v", err)
	}
	return expired
}

func newSubscriptionExpiryTest(t *testing.T) (*gorm.DB, string, time.Time) {
	t.Helper()
	db := sqlitextest.Open(t)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	return db, userID, time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
}

func seedSubscriptionPool(t *testing.T, db *gorm.DB, account sqlitex.CreditAccount, poolGrant string) {
	t.Helper()
	if err := db.Create(&account).Error; err != nil {
		t.Fatal(err)
	}
	if poolGrant == "" {
		return
	}
	if err := db.Exec("UPDATE credit_accounts SET pool_grant_id = ? WHERE user_id = ?", poolGrant, account.UserId).Error; err != nil {
		t.Fatal(err)
	}
}

func loadExpireRows(t *testing.T, db *gorm.DB, userID string) []sqlitex.CreditTransaction {
	t.Helper()
	var rows []sqlitex.CreditTransaction
	if err := db.Where("user_id = ? AND type = ?", userID, TypeExpire).Order("rowid").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestExpireSubscriptionPoolZeroesPositiveBalanceAndPreservesOtherPools(t *testing.T) {
	db, userID, at := newSubscriptionExpiryTest(t)
	future := at.Add(24 * time.Hour).Unix()
	seedSubscriptionPool(t, db, sqlitex.CreditAccount{
		UserId:              userID,
		SubscriptionBalance: 320,
		TopupBalance:        42,
		TrialBalance:        80,
		TrialExpiresAt:      &future,
		BetaBalance:         60,
		BetaExpiresAt:       &future,
		PeriodEnd:           1800000000,
		UpdatedAt:           at.UnixMilli(),
	}, "grant_period")

	if !expireSubscriptionInTx(t, db, userID, "sub_ended", at) {
		t.Fatal("expired = false, want true")
	}

	var acc sqlitex.CreditAccount
	if err := db.Where("user_id = ?", userID).First(&acc).Error; err != nil {
		t.Fatal(err)
	}
	if acc.SubscriptionBalance != 0 {
		t.Errorf("subscription_balance = %d, want 0", acc.SubscriptionBalance)
	}
	if acc.TopupBalance != 42 || acc.TrialBalance != 80 || acc.BetaBalance != 60 || acc.PeriodEnd != 1800000000 {
		t.Errorf("other pools or period_end changed: %+v", acc)
	}
	var poolGrant string
	if err := db.Raw("SELECT COALESCE(pool_grant_id, '') FROM credit_accounts WHERE user_id = ?", userID).Scan(&poolGrant).Error; err != nil {
		t.Fatal(err)
	}
	if poolGrant != "grant_period" {
		t.Errorf("pool_grant_id = %q, want grant_period", poolGrant)
	}

	rows := loadExpireRows(t, db, userID)
	if len(rows) != 1 {
		t.Fatalf("EXPIRE rows = %d, want 1", len(rows))
	}
	r := rows[0]
	wantKey := "subscription-expire:sub_ended"
	if r.Amount != -320 || r.BalanceAfter != 0 || r.Feature != FeatureSubscription ||
		r.TotalBalanceAfter == nil || *r.TotalBalanceAfter != 182 ||
		r.StripeEventId == nil || *r.StripeEventId != wantKey ||
		!strings.Contains(r.Note, "sub_ended") {
		t.Errorf("EXPIRE row = %+v, want -320 feature=subscription total=182 key=%q note containing sub_ended", r, wantKey)
	}
}

func TestExpireSubscriptionBalanceWithoutAKeyLeavesTheTerminationKeyFree(t *testing.T) {
	db, userID, at := newSubscriptionExpiryTest(t)
	seedSubscriptionPool(t, db, sqlitex.CreditAccount{
		UserId:              userID,
		SubscriptionBalance: 50,
		PeriodEnd:           1800000000,
		UpdatedAt:           at.UnixMilli(),
	}, "grant_period")

	var expired bool
	if err := db.Transaction(func(tx *gorm.DB) error {
		var err error
		expired, err = ExpireSubscriptionBalanceTx(tx, userID, at, SubscriptionExpiry{})
		return err
	}); err != nil {
		t.Fatalf("ExpireSubscriptionBalanceTx: %v", err)
	}
	if !expired {
		t.Fatal("unkeyed expire = false, want true")
	}

	rows := loadExpireRows(t, db, userID)
	if len(rows) != 1 || rows[0].Amount != -50 || rows[0].Feature != FeatureSubscription || rows[0].StripeEventId != nil || rows[0].Note != "" {
		t.Fatalf("unkeyed EXPIRE = %+v, want one -50 subscription row with no key and no note", rows)
	}
	var poolGrant string
	var periodEnd int64
	if err := db.Raw("SELECT COALESCE(pool_grant_id, ''), COALESCE(period_end, 0) FROM credit_accounts WHERE user_id = ?", userID).Row().Scan(&poolGrant, &periodEnd); err != nil {
		t.Fatal(err)
	}
	if poolGrant != "grant_period" || periodEnd != 1800000000 {
		t.Errorf("provenance = grant %q period %d, want grant_period and 1800000000", poolGrant, periodEnd)
	}

	if err := db.Model(&sqlitex.CreditAccount{}).Where("user_id = ?", userID).Update("subscription_balance", 20).Error; err != nil {
		t.Fatal(err)
	}
	if !expireSubscriptionInTx(t, db, userID, "sub_later", at.Add(time.Minute)) {
		t.Fatal("termination expire = false, want true after an unkeyed forfeit")
	}
	rows = loadExpireRows(t, db, userID)
	if len(rows) != 2 || rows[1].Amount != -20 || rows[1].StripeEventId == nil || *rows[1].StripeEventId != "subscription-expire:sub_later" || rows[1].Note != "Stripe subscription sub_later ended" {
		t.Fatalf("EXPIRE rows = %+v, want the unkeyed row and then the termination key", rows)
	}
}

func TestExpireSubscriptionPoolGuardsAgainstDuplicatesBySubscriptionKey(t *testing.T) {
	db, userID, at := newSubscriptionExpiryTest(t)
	if err := db.Create(&sqlitex.CreditAccount{
		UserId:              userID,
		SubscriptionBalance: 320,
		UpdatedAt:           at.UnixMilli(),
	}).Error; err != nil {
		t.Fatal(err)
	}

	if !expireSubscriptionInTx(t, db, userID, "sub_ended", at) {
		t.Fatal("first expire = false, want true")
	}

	// Even if balance is non-zero, the same subscription business key never writes a second row.
	if err := db.Model(&sqlitex.CreditAccount{}).Where("user_id = ?", userID).Update("subscription_balance", 100).Error; err != nil {
		t.Fatal(err)
	}
	if expireSubscriptionInTx(t, db, userID, "sub_ended", at.Add(time.Minute)) {
		t.Fatal("second expire = true, want false")
	}

	var count int64
	if err := db.Model(&sqlitex.CreditTransaction{}).Where("user_id = ? AND type = ?", userID, TypeExpire).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Errorf("EXPIRE row count = %d, want 1", count)
	}
}

func TestExpireSubscriptionPoolSkipsNonPositiveAndMissingAccount(t *testing.T) {
	cases := []struct {
		name    string
		seed    bool
		balance int64
	}{
		{"missing credit account", false, 0},
		{"zero balance", true, 0},
		{"negative balance", true, -10},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db, userID, at := newSubscriptionExpiryTest(t)
			if tc.seed {
				if err := db.Create(&sqlitex.CreditAccount{
					UserId:              userID,
					SubscriptionBalance: tc.balance,
					UpdatedAt:           at.UnixMilli(),
				}).Error; err != nil {
					t.Fatal(err)
				}
			}

			if expireSubscriptionInTx(t, db, userID, "sub_ended", at) {
				t.Error("expired = true, want false")
			}

			var txns, accounts int64
			if err := db.Model(&sqlitex.CreditTransaction{}).Where("user_id = ?", userID).Count(&txns).Error; err != nil {
				t.Fatal(err)
			}
			if txns != 0 {
				t.Errorf("ledger rows = %d, want 0", txns)
			}
			if !tc.seed {
				if err := db.Model(&sqlitex.CreditAccount{}).Where("user_id = ?", userID).Count(&accounts).Error; err != nil {
					t.Fatal(err)
				}
				if accounts != 0 {
					t.Errorf("credit_accounts rows = %d, want 0 (must not create account)", accounts)
				}
			}
		})
	}
}
