package adapters

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"enx-api/billing/credit"
	"enx-api/referral"
	"enx-api/schema"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

// newLedgerDB opens a fresh database and returns a Ledger on it.
func newLedgerDB(t *testing.T) Ledger {
	t.Helper()
	prev := sqlitex.DB
	sqlitex.Init(filepath.Join(t.TempDir(), "test.db"))
	db := sqlitex.DB
	t.Cleanup(func() { raw, _ := db.DB(); _ = raw.Close(); sqlitex.DB = prev })
	return testLedger(db)
}

// testLedger looks every user's email HMAC up as "h:<user id>".
func testLedger(db *gorm.DB) Ledger {
	return Ledger{
		Credit:    credit.NewLedger(db),
		EmailHMAC: func(_ context.Context, userID string) (string, error) { return "h:" + userID, nil },
	}
}

func TestLedgerGrantsTheInviteeBonusIntoTheTrialPool(t *testing.T) {
	ledger := newLedgerDB(t)
	if err := sqlitex.DB.Exec("INSERT INTO users(id) VALUES ('bob')").Error; err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(14 * 24 * time.Hour).Truncate(time.Second)

	got, err := ledger.GrantInviteeBonus(context.Background(), "bob", referral.Bonus{
		Amount: 100, ExpiresAt: expires, TrialAmount: 100, TrialTTL: 7 * 24 * time.Hour,
	})
	if err != nil {
		t.Fatalf("GrantInviteeBonus: %v", err)
	}
	if !got.Equal(expires) {
		t.Fatalf("expiry = %v, want %v", got, expires)
	}
	var acc schema.CreditAccount
	sqlitex.DB.Where("user_id = ?", "bob").First(&acc)
	if acc.TrialBalance != 200 {
		t.Fatalf("trial = %d, want 200 (backfilled trial + bonus)", acc.TrialBalance)
	}
	var grant schema.TrialGrant
	if err := sqlitex.DB.First(&grant).Error; err != nil || grant.EmailHmac != "h:bob" || grant.UserId != "bob" {
		t.Fatalf("trial grant record = %+v, %v; want bob's email HMAC", grant, err)
	}
}

func TestLedgerGrantsTheReferrerRewardIntoTheTopupPool(t *testing.T) {
	ledger := newLedgerDB(t)
	if err := sqlitex.DB.Create(&schema.User{Id: "alice", AuthSubject: "user_alice", Name: "alice"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := ledger.GrantReferrerReward(context.Background(), "alice", 300, "referral-reward:bob"); err != nil {
		t.Fatalf("GrantReferrerReward: %v", err)
	}
	var acc schema.CreditAccount
	sqlitex.DB.Where("user_id = ?", "alice").First(&acc)
	if acc.TopupBalance != 300 {
		t.Fatalf("topup = %d, want 300", acc.TopupBalance)
	}
}

func TestLedgerRemembersWhichRewardsItGranted(t *testing.T) {
	ledger := newLedgerDB(t)
	ctx := context.Background()
	if err := sqlitex.DB.Create(&schema.User{Id: "alice", AuthSubject: "user_alice", Name: "alice"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := ledger.GrantReferrerReward(ctx, "alice", 300, "referral-reward:bob"); err != nil {
		t.Fatalf("GrantReferrerReward: %v", err)
	}

	for key, want := range map[string]bool{"referral-reward:bob": true, "referral-reward:carol": false} {
		got, err := ledger.RewardGranted(ctx, key)
		if err != nil || got != want {
			t.Errorf("RewardGranted(%q) = %v, %v; want %v", key, got, err, want)
		}
	}
}

func TestLedgerReportsADeletedReferrerAsTheReferralSentinel(t *testing.T) {
	ledger := newLedgerDB(t)
	ctx := context.Background()

	err := ledger.GrantReferrerReward(ctx, "ghost", 300, "referral-reward:bob")
	if !errors.Is(err, referral.ErrReferrerDeleted) {
		t.Fatalf("GrantReferrerReward to a missing user = %v, want referral.ErrReferrerDeleted", err)
	}

	err = ledger.GrantReferrerReward(ctx, "ghost", 0, "referral-reward:carol")
	if err == nil || errors.Is(err, referral.ErrReferrerDeleted) {
		t.Fatalf("GrantReferrerReward of 0 = %v, want an ordinary error", err)
	}
}

// A deletion in progress may still be released, so the reward is not
// forfeited: the error stays ordinary and the service retries.
func TestLedgerReportsADeletionInProgressAsAnOrdinaryError(t *testing.T) {
	ledger := newLedgerDB(t)
	if err := sqlitex.DB.Create(&schema.User{Id: "alice", AuthSubject: "user_alice", Name: "alice"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.DB.Exec("INSERT INTO account_deletion_gates (user_id, state, started_at, updated_at) VALUES ('alice', 'in_progress', 1, 1)").Error; err != nil {
		t.Fatal(err)
	}

	err := ledger.GrantReferrerReward(context.Background(), "alice", 300, "referral-reward:bob")
	if err == nil || errors.Is(err, referral.ErrReferrerDeleted) {
		t.Fatalf("GrantReferrerReward during deletion = %v, want an ordinary error", err)
	}
}
