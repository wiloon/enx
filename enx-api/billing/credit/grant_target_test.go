package credit

import (
	"context"
	"errors"
	"testing"
	"time"

	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

// grantWriters are the ledger's four grant paths, each granting to userID.
func grantWriters(t *testing.T, db *gorm.DB) map[string]func(userID string) error {
	ledger := NewLedger(db)
	return map[string]func(userID string) error{
		"admin": func(userID string) error {
			return ledger.GrantAdmin(context.Background(), userID, 10, "support")
		},
		"trial": func(userID string) error {
			_, err := grantTrialInTx(t, db, userID, "h:"+userID, 10, time.Hour)
			return err
		},
		"referral bonus with trial backfill": func(userID string) error {
			_, err := ledger.GrantReferralBonus(context.Background(), userID, ReferralBonus{
				Amount: 10, ExpiresAt: time.Now().Add(time.Hour),
				TrialAmount: 10, TrialTTL: time.Hour, EmailHMAC: "h:" + userID,
			})
			return err
		},
		"referral reward": func(userID string) error {
			return ledger.GrantReferralReward(context.Background(), userID, 10, "referral-reward:invitee-of-"+userID)
		},
	}
}

func setDeletionGate(t *testing.T, db *gorm.DB, userID, state string) {
	t.Helper()
	if err := db.Exec("INSERT INTO account_deletion_gates (user_id, state, started_at, updated_at) VALUES (?, ?, 1, 1)", userID, state).Error; err != nil {
		t.Fatalf("set deletion gate: %v", err)
	}
}

func countGrantEffects(t *testing.T, db *gorm.DB, userID string) (accounts, transactions, trialGrants int64) {
	t.Helper()
	for table, n := range map[string]*int64{"credit_accounts": &accounts, "credit_transactions": &transactions, "trial_grants": &trialGrants} {
		if err := db.Raw("SELECT count(*) FROM "+table+" WHERE user_id = ?", userID).Scan(n).Error; err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
	}
	return accounts, transactions, trialGrants
}

func TestEveryGrantWriterHonoursTheDeletionGate(t *testing.T) {
	db := sqlitextest.Open(t)
	cases := []struct {
		gate     string
		userRow  bool
		want     error
		scenario string
	}{
		{gate: "in_progress", userRow: true, want: ErrDeletionInProgress, scenario: "deletion in progress"},
		{gate: "deleted", userRow: true, want: ErrNoUser, scenario: "deleted gate"},
		{userRow: false, want: ErrNoUser, scenario: "no users row"},
	}
	for name, grant := range grantWriters(t, db) {
		for _, c := range cases {
			t.Run(name+"/"+c.scenario, func(t *testing.T) {
				userID := "u-" + t.Name()
				if c.userRow {
					seedCreditUser(t, db, userID)
				}
				if c.gate != "" {
					setDeletionGate(t, db, userID, c.gate)
				}

				if err := grant(userID); !errors.Is(err, c.want) {
					t.Fatalf("grant = %v, want %v", err, c.want)
				}
				if a, tx, tg := countGrantEffects(t, db, userID); a+tx+tg != 0 {
					t.Errorf("credit_accounts=%d credit_transactions=%d trial_grants=%d, want nothing written", a, tx, tg)
				}
			})
		}
	}
}

func TestTrialAndBonusReplayedAfterDeletionRecreateNoBalance(t *testing.T) {
	db := sqlitextest.Open(t)
	writers := grantWriters(t, db)
	for _, c := range []struct {
		name string
		rows int64
	}{
		{name: "trial", rows: 1},
		{name: "referral bonus with trial backfill", rows: 2},
	} {
		t.Run(c.name, func(t *testing.T) {
			userID := "u-" + t.Name()
			seedCreditUser(t, db, userID)
			if err := writers[c.name](userID); err != nil {
				t.Fatalf("grant: %v", err)
			}
			for _, table := range []string{"credit_accounts WHERE user_id", "users WHERE id"} {
				if err := db.Exec("DELETE FROM "+table+" = ?", userID).Error; err != nil {
					t.Fatalf("delete the account: %v", err)
				}
			}
			setDeletionGate(t, db, userID, "deleted")

			if err := writers[c.name](userID); err != nil {
				t.Fatalf("replay = %v, want the processed key to be a no-op", err)
			}
			if a, tx, _ := countGrantEffects(t, db, userID); a != 0 || tx != c.rows {
				t.Errorf("credit_accounts=%d credit_transactions=%d, want 0 and the %d retained", a, tx, c.rows)
			}
		})
	}
}
