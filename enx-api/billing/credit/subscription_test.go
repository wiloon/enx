package credit

import (
	"strings"
	"testing"
	"time"

	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	"gorm.io/gorm"
)

func TestExpireSubscriptionPoolZeroesPositiveBalanceAndPreservesOtherPools(t *testing.T) {
	db := sqlitextest.Open(t)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	at := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	future := at.Add(24 * time.Hour).Unix()
	if err := db.Create(&sqlitex.CreditAccount{
		UserId:              userID,
		SubscriptionBalance: 320,
		TopupBalance:        42,
		TrialBalance:        80,
		TrialExpiresAt:      &future,
		BetaBalance:         60,
		BetaExpiresAt:       &future,
		PeriodEnd:           1800000000,
		UpdatedAt:           at.UnixMilli(),
	}).Error; err != nil {
		t.Fatal(err)
	}

	var expired bool
	if err := db.Transaction(func(tx *gorm.DB) error {
		var err error
		expired, err = ExpireSubscriptionPoolTx(tx, userID, "sub_ended", at)
		return err
	}); err != nil {
		t.Fatalf("ExpireSubscriptionPoolTx: %v", err)
	}
	if !expired {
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

	var rows []sqlitex.CreditTransaction
	if err := db.Where("user_id = ? AND type = ?", userID, TypeExpire).Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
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

func TestExpireSubscriptionPoolGuardsAgainstDuplicatesBySubscriptionKey(t *testing.T) {
	db := sqlitextest.Open(t)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	at := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	if err := db.Create(&sqlitex.CreditAccount{
		UserId:              userID,
		SubscriptionBalance: 320,
		UpdatedAt:           at.UnixMilli(),
	}).Error; err != nil {
		t.Fatal(err)
	}

	if err := db.Transaction(func(tx *gorm.DB) error {
		expired, err := ExpireSubscriptionPoolTx(tx, userID, "sub_ended", at)
		if err != nil || !expired {
			t.Fatalf("first expire = %v, %v; want true, nil", expired, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Even if balance is non-zero, the same subscription business key never writes a second row.
	if err := db.Model(&sqlitex.CreditAccount{}).Where("user_id = ?", userID).Update("subscription_balance", 100).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Transaction(func(tx *gorm.DB) error {
		expired, err := ExpireSubscriptionPoolTx(tx, userID, "sub_ended", at.Add(time.Minute))
		if err != nil || expired {
			t.Fatalf("second expire = %v, %v; want false, nil", expired, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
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
			db := sqlitextest.Open(t)
			userID := "u-" + t.Name()
			seedCreditUser(t, db, userID)
			at := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
			if tc.seed {
				if err := db.Create(&sqlitex.CreditAccount{
					UserId:              userID,
					SubscriptionBalance: tc.balance,
					UpdatedAt:           at.UnixMilli(),
				}).Error; err != nil {
					t.Fatal(err)
				}
			}

			var expired bool
			if err := db.Transaction(func(tx *gorm.DB) error {
				var err error
				expired, err = ExpireSubscriptionPoolTx(tx, userID, "sub_ended", at)
				return err
			}); err != nil {
				t.Fatalf("ExpireSubscriptionPoolTx: %v", err)
			}
			if expired {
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
