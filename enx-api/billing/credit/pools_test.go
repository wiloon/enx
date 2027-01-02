package credit

import (
	"context"
	"testing"
	"time"

	sqlitextest "enx-api/schema/schematest"
)

func TestPoolsReturnsThreeBalancesAndTheTrialExpiry(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 11, 22)
	mustGrantTrial(t, db, userID, 33, time.Hour)

	subscription, topup, trial, expiresAt, err := ledger.Pools(context.Background(), userID)

	if err != nil {
		t.Fatalf("Pools: %v", err)
	}
	if subscription != 11 || topup != 22 || trial != 33 {
		t.Errorf("pools = %d, %d, %d, want 11, 22, 33", subscription, topup, trial)
	}
	account := loadAccount(t, db, userID)
	if account.TrialExpiresAt == nil || expiresAt.Unix() != *account.TrialExpiresAt {
		t.Errorf("trial expiry = %v, want the account's %v", expiresAt, account.TrialExpiresAt)
	}
}

func TestPoolsOfAnAbsentAccountAreZeros(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	subscription, topup, trial, expiresAt, err := ledger.Pools(context.Background(), "u-"+t.Name())

	if err != nil {
		t.Fatalf("Pools: %v", err)
	}
	if subscription != 0 || topup != 0 || trial != 0 || !expiresAt.IsZero() {
		t.Errorf("pools = %d, %d, %d, %v, want zeros and the zero time", subscription, topup, trial, expiresAt)
	}
}
