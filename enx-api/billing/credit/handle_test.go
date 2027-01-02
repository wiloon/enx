package credit

import (
	"context"
	"testing"
	"time"

	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

// Each Ledger method uses the handle NewLedger was given. Every case opens
// that database first and a second one after it, which points the legacy
// global at the second: a method that strays reads or writes the wrong one.
// Fixtures and assertions go straight to the handles.

const handleUser = "u-handle"

func openTwo(t *testing.T) (first, second *gorm.DB) {
	t.Helper()
	first = sqlitextest.Open(t)
	second = sqlitextest.Open(t)
	return first, second
}

type ledgerState struct {
	subscription, topup, trial, rows int64
}

func stateOf(t *testing.T, db *gorm.DB, userID string) ledgerState {
	t.Helper()
	account := loadAccount(t, db, userID)
	s := ledgerState{subscription: account.SubscriptionBalance, topup: account.TopupBalance, trial: account.TrialBalance}
	if err := db.Model(&sqlitex.CreditTransaction{}).Where("user_id = ?", userID).Count(&s.rows).Error; err != nil {
		t.Fatalf("count ledger rows: %v", err)
	}
	return s
}

// seedPools gives handleUser all three pools in db; the grant leaves one
// ledger row.
func seedPools(t *testing.T, db *gorm.DB, subscription, topup, trial int64) {
	t.Helper()
	seedCreditUser(t, db, handleUser)
	seedPaidPools(t, db, handleUser, subscription, topup)
	mustGrantTrial(t, db, handleUser, trial, time.Hour)
}

func TestBalanceReadsTheLedgersDatabase(t *testing.T) {
	first, _ := openTwo(t)
	seedPools(t, first, 10, 20, 30)

	balance, err := NewLedger(first).Balance(context.Background(), handleUser)

	if err != nil || balance != 60 {
		t.Fatalf("Balance = %d, %v; want 60, nil", balance, err)
	}
}

func TestPoolsReadsTheLedgersDatabase(t *testing.T) {
	first, _ := openTwo(t)
	seedPools(t, first, 10, 20, 30)

	subscription, topup, trial, expiresAt, err := NewLedger(first).Pools(context.Background(), handleUser)

	if err != nil || subscription != 10 || topup != 20 || trial != 30 {
		t.Fatalf("Pools = %d, %d, %d, %v; want 10, 20, 30, nil", subscription, topup, trial, err)
	}
	if want := *loadAccount(t, first, handleUser).TrialExpiresAt; expiresAt.Unix() != want {
		t.Errorf("trial expiry = %v, want unix %d", expiresAt, want)
	}
}

func TestTrialReadsTheLedgersDatabase(t *testing.T) {
	first, _ := openTwo(t)
	seedPools(t, first, 10, 20, 30)

	balance, expiresAt, err := NewLedger(first).Trial(context.Background(), handleUser)

	if err != nil || balance != 30 {
		t.Fatalf("Trial = %d, %v; want 30, nil", balance, err)
	}
	if want := *loadAccount(t, first, handleUser).TrialExpiresAt; expiresAt.Unix() != want {
		t.Errorf("trial expiry = %v, want unix %d", expiresAt, want)
	}
}

func TestRewardGrantedReadsTheLedgersDatabase(t *testing.T) {
	first, _ := openTwo(t)
	key := "referral-reward:invitee"
	if err := first.Create(&sqlitex.CreditTransaction{
		Id: "reward", UserId: handleUser, Type: TypeGrantReferralReward, StripeEventId: &key,
	}).Error; err != nil {
		t.Fatalf("seed the reward row: %v", err)
	}

	granted, err := NewLedger(first).RewardGranted(context.Background(), key)

	if err != nil || !granted {
		t.Fatalf("RewardGranted = %v, %v; want true, nil", granted, err)
	}
}

func TestLedgerWritesStayInTheLedgersDatabase(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name  string
		write func(*Ledger) error
		want  ledgerState
		row   string
	}{
		{
			name:  "GrantAdmin",
			write: func(l *Ledger) error { return l.GrantAdmin(ctx, handleUser, 5, "support") },
			want:  ledgerState{subscription: 10, topup: 25, trial: 30, rows: 2},
			row:   TypeGrantAdmin,
		},
		{
			name:  "DeductAdmin",
			write: func(l *Ledger) error { return l.DeductAdmin(ctx, handleUser, 5, "correction") },
			want:  ledgerState{subscription: 10, topup: 15, trial: 30, rows: 2},
			row:   TypeDeductAdmin,
		},
		{
			name:  "Settle",
			write: func(l *Ledger) error { return l.Settle(ctx, handleUser, "translate_sentence", 35) },
			want:  ledgerState{subscription: 5, topup: 20, trial: 0, rows: 2},
			row:   TypeSettle,
		},
		{
			name: "GrantReferralBonus",
			write: func(l *Ledger) error {
				_, err := l.GrantReferralBonus(ctx, handleUser, ReferralBonus{Amount: 5, ExpiresAt: time.Now().Add(2 * time.Hour)})
				return err
			},
			want: ledgerState{subscription: 10, topup: 20, trial: 35, rows: 2},
			row:  TypeGrantReferralBonus,
		},
		{
			name:  "GrantReferralReward",
			write: func(l *Ledger) error { return l.GrantReferralReward(ctx, handleUser, 5, "referral-reward:invitee") },
			want:  ledgerState{subscription: 10, topup: 25, trial: 30, rows: 2},
			row:   TypeGrantReferralReward,
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			first, second := openTwo(t)
			seedPools(t, first, 10, 20, 30)
			seedPools(t, second, 100, 200, 300)
			untouched := stateOf(t, second, handleUser)

			if err := c.write(NewLedger(first)); err != nil {
				t.Fatalf("%s: %v", c.name, err)
			}

			if got := stateOf(t, first, handleUser); got != c.want {
				t.Errorf("first database = %+v, want %+v", got, c.want)
			}
			var rows int64
			if err := first.Model(&sqlitex.CreditTransaction{}).Where("user_id = ? AND type = ?", handleUser, c.row).Count(&rows).Error; err != nil || rows != 1 {
				t.Errorf("%s rows in the first database = %d (%v), want 1", c.row, rows, err)
			}
			if got := stateOf(t, second, handleUser); got != untouched {
				t.Errorf("second database = %+v, want it left at %+v", got, untouched)
			}
		})
	}
}

func TestExpireTrialsScansAndWritesTheLedgersDatabase(t *testing.T) {
	first, second := openTwo(t)
	due, other := "u-due", "u-due-elsewhere"
	seedCreditUser(t, first, due)
	mustGrantTrial(t, first, due, 30, time.Hour)
	seedCreditUser(t, second, other)
	mustGrantTrial(t, second, other, 30, time.Hour)
	setClock(t, time.Now().Add(2*time.Hour))

	run, err := NewLedger(first).ExpireTrials(context.Background())

	if err != nil || run.Expired != 1 || len(run.Errors) != 0 {
		t.Fatalf("ExpireTrials = %+v, %v; want one expiry and no errors", run, err)
	}
	if acc := loadAccount(t, first, due); acc.TrialBalance != 0 || expireRows(t, first, due) != 1 {
		t.Errorf("first database: trial %d, %d EXPIRE rows; want 0 and 1", acc.TrialBalance, expireRows(t, first, due))
	}
	if acc := loadAccount(t, second, other); acc.TrialBalance != 30 || expireRows(t, second, other) != 0 {
		t.Errorf("second database: trial %d, %d EXPIRE rows; want 30 and none", acc.TrialBalance, expireRows(t, second, other))
	}
}
