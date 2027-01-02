package main

import (
	"context"
	"testing"
	"time"

	"enx-api/billing/credit"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"
)

// startJob runs a periodic job in the background and stops it when the test
// ends.
func startJob(t *testing.T, job func(ctx context.Context)) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		job(ctx)
	}()
	t.Cleanup(func() { cancel(); <-done })
}

// The trial expiry job sweeps the ledger it is given as soon as it starts,
// without waiting for the hourly tick.
func TestTrialExpiryJobSweepsTheLedgerItIsGiven(t *testing.T) {
	db := sqlitextest.Open(t)
	for _, statement := range []string{
		"INSERT INTO users (id) VALUES ('u-lapsed')",
		"INSERT INTO credit_accounts (user_id, trial_balance, trial_expires_at, updated_at) VALUES ('u-lapsed', 30, 1, 1)",
	} {
		if err := db.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
	startJob(t, func(ctx context.Context) { runTrialExpiry(ctx, credit.NewLedger(db)) })

	deadline := time.Now().Add(5 * time.Second)
	for {
		var rows int64
		if err := db.Model(&sqlitex.CreditTransaction{}).Where("user_id = ? AND type = ? AND amount = ?", "u-lapsed", credit.TypeExpire, -30).Count(&rows).Error; err != nil {
			t.Fatal(err)
		}
		if rows == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d EXPIRE rows, want 1 from the job's first sweep", rows)
		}
		time.Sleep(10 * time.Millisecond)
	}
	var account sqlitex.CreditAccount
	if err := db.Where("user_id = ?", "u-lapsed").First(&account).Error; err != nil || account.TrialBalance != 0 {
		t.Fatalf("trial balance = %d, %v; want 0", account.TrialBalance, err)
	}
}
