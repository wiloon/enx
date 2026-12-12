package credit

import (
	"context"
	"testing"
	"time"

	"enx-api/utils/sqlitex/sqlitextest"

	"gorm.io/gorm"
)

// ADR-123 Decision 4: the beta credit pool has its own expiry, is spent after
// the trial and before the subscription pool, and is forfeited with one EXPIRE
// row (feature "beta").

func mustGrantBeta(t *testing.T, db *gorm.DB, userID string, membershipID, amount int64, at time.Time, expiresAt *time.Time) {
	t.Helper()
	err := db.Transaction(func(tx *gorm.DB) error {
		return GrantBetaTx(tx, userID, membershipID, amount, "beta", at, expiresAt)
	})
	if err != nil {
		t.Fatalf("setup GrantBetaTx: %v", err)
	}
}

// betaUser opens a database with one seeded account and returns the
// current time and a beta expiry an hour after it.
func betaUser(t *testing.T) (db *gorm.DB, userID string, start, exp time.Time) {
	t.Helper()
	db = sqlitextest.Open(t)
	userID = "u-" + t.Name()
	seedCreditUser(t, db, userID)
	start = time.Now()
	return db, userID, start, start.Add(time.Hour)
}

func TestGrantBetaWithoutExpiryCreditsTopup(t *testing.T) {
	db := sqlitextest.Open(t)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	mustGrantBeta(t, db, userID, 1, 50, time.Now(), nil)

	acc := loadAccount(t, db, userID)
	if acc.TopupBalance != 50 || acc.BetaBalance != 0 || acc.BetaExpiresAt != nil {
		t.Fatalf("got topup=%d beta=%d expires=%v, want 50/0/nil", acc.TopupBalance, acc.BetaBalance, acc.BetaExpiresAt)
	}
	if row := lastLedgerRow(t, db, userID, TypeGrantBeta); row.BalanceAfter != 50 {
		t.Errorf("balance_after = %d, want the top-up balance 50", row.BalanceAfter)
	}
}

func TestGrantBetaWithExpiryCreditsTheBetaPoolAndKeepsTheLaterExpiry(t *testing.T) {
	db := sqlitextest.Open(t)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	at := time.Now()
	later, sooner := at.Add(48*time.Hour), at.Add(24*time.Hour)

	mustGrantBeta(t, db, userID, 1, 50, at, &later)
	if row := lastLedgerRow(t, db, userID, TypeGrantBeta); row.BalanceAfter != 50 {
		t.Errorf("first balance_after = %d, want the beta balance 50", row.BalanceAfter)
	}
	mustGrantBeta(t, db, userID, 2, 20, at, &sooner)
	mustGrantBeta(t, db, userID, 2, 20, at, &sooner) // repeated key: no-op

	acc := loadAccount(t, db, userID)
	if acc.BetaBalance != 70 || acc.TopupBalance != 0 || acc.BetaExpiresAt == nil || *acc.BetaExpiresAt != later.Unix() {
		t.Fatalf("got beta=%d topup=%d expires=%v, want 70/0/%d", acc.BetaBalance, acc.TopupBalance, acc.BetaExpiresAt, later.Unix())
	}
	if row := lastLedgerRow(t, db, userID, TypeGrantBeta); row.BalanceAfter != 70 {
		t.Errorf("second balance_after = %d, want 70", row.BalanceAfter)
	}
	rows := ledgerTotals(t, db, userID)
	assertReconciles(t, rows)
	if len(rows) != 2 {
		t.Errorf("rows = %v, want two grants (the repeat is a no-op)", types(rows))
	}
}

func TestGrantBetaToASpentPoolTakesTheNewExpiry(t *testing.T) {
	db := sqlitextest.Open(t)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	start := time.Now()
	long, short := start.Add(90*24*time.Hour), start.Add(30*24*time.Hour)
	mustGrantBeta(t, db, userID, 1, 10, start, &long)
	if err := NewLedger(db).Settle(context.Background(), userID, "translate_sentence", 10); err != nil {
		t.Fatalf("Settle: %v", err)
	}

	mustGrantBeta(t, db, userID, 2, 5, start, &short)

	acc := loadAccount(t, db, userID)
	if acc.BetaBalance != 5 || acc.BetaExpiresAt == nil || *acc.BetaExpiresAt != short.Unix() {
		t.Fatalf("got beta=%d expires=%v, want 5/%d (the spent pool's old expiry must not carry over)", acc.BetaBalance, acc.BetaExpiresAt, short.Unix())
	}
}

func TestGrantAfterBetaExpiryWritesOneBetaExpireFirst(t *testing.T) {
	db, userID, start, exp := betaUser(t)
	mustGrantBeta(t, db, userID, 1, 40, start, &exp)
	later := start.Add(2 * time.Hour)
	exp2 := later.Add(time.Hour)
	setClock(t, later)

	mustGrantBeta(t, db, userID, 2, 10, later, &exp2)

	rows := ledgerTotals(t, db, userID)
	if !sameTypes(rows, TypeGrantBeta, TypeExpire, TypeGrantBeta) || rows[1].Feature != "beta" {
		t.Fatalf("rows = %+v, want GRANT_BETA, EXPIRE(beta), GRANT_BETA", rows)
	}
	assertReconciles(t, rows)
	if acc := loadAccount(t, db, userID); acc.BetaBalance != 10 {
		t.Errorf("beta balance = %d, want only the new 10", acc.BetaBalance)
	}
	mustSweep(t, NewLedger(db))
	if n := expireRows(t, db, userID); n != 1 {
		t.Errorf("EXPIRE rows after a sweep = %d, want 1", n)
	}
}

func TestSettleAfterTrialAndBetaExpiryWritesOneExpireEach(t *testing.T) {
	db, userID, start, exp := betaUser(t)
	mustGrantTrial(t, db, userID, 30, time.Hour)
	mustGrantBeta(t, db, userID, 1, 40, start, &exp)
	setClock(t, start.Add(2*time.Hour))

	if err := NewLedger(db).Settle(context.Background(), userID, "translate_sentence", 5); err != nil {
		t.Fatalf("Settle: %v", err)
	}

	rows := ledgerTotals(t, db, userID)
	if !sameTypes(rows, TypeGrantTrial, TypeGrantBeta, TypeExpire, TypeExpire, TypeSettle) {
		t.Fatalf("rows = %+v", rows)
	}
	assertReconciles(t, rows[:])
	if rows[2].Feature != "trial" || rows[3].Feature != "beta" {
		t.Errorf("expire features = %q, %q, want trial then beta", rows[2].Feature, rows[3].Feature)
	}
	mustSweep(t, NewLedger(db))
	if n := expireRows(t, db, userID); n != 2 {
		t.Errorf("EXPIRE rows after a sweep = %d, want 2", n)
	}
}

func TestExpireTrialsForfeitsABetaPoolWithOneRowAndReconciles(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	both, betaOnly := "u-"+t.Name()+"-both", "u-"+t.Name()+"-beta"
	start := time.Now()
	exp := start.Add(time.Hour)
	for _, id := range []string{both, betaOnly} {
		seedCreditUser(t, db, id)
	}
	mustGrantTrial(t, db, both, 30, time.Hour)
	mustGrantBeta(t, db, both, 1, 40, start, &exp)
	mustGrantBeta(t, db, betaOnly, 2, 25, start, &exp)
	setClock(t, start.Add(2*time.Hour))

	run := mustSweep(t, ledger)
	mustSweep(t, ledger)

	if run.Expired != 3 {
		t.Errorf("Expired = %d, want 3 pools forfeited", run.Expired)
	}
	if n := expireRows(t, db, both); n != 2 {
		t.Errorf("EXPIRE rows with both pools = %d, want 2 across two runs", n)
	}
	if n := expireRows(t, db, betaOnly); n != 1 {
		t.Errorf("EXPIRE rows of the beta-only pool = %d, want 1", n)
	}
	assertReconciles(t, ledgerTotals(t, db, both))
	rows := ledgerTotals(t, db, betaOnly)
	assertReconciles(t, rows)
	if rows[len(rows)-1].Feature != "beta" {
		t.Errorf("feature = %q, want beta", rows[len(rows)-1].Feature)
	}
	if acc := loadAccount(t, db, both); acc.BetaBalance != 0 || acc.TrialBalance != 0 {
		t.Errorf("pools after the sweep = trial %d beta %d, want 0/0", acc.TrialBalance, acc.BetaBalance)
	}
}

func TestSettleDrawsTrialThenBetaThenSubscriptionThenTopup(t *testing.T) {
	db := sqlitextest.Open(t)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 10, 10)
	start := time.Now()
	soon := start.Add(time.Hour)
	mustGrantBeta(t, db, userID, 1, 6, start, &soon) // expires before the trial
	mustGrantTrial(t, db, userID, 5, 10*time.Hour)

	if err := NewLedger(db).Settle(context.Background(), userID, "translate_sentence", 14); err != nil {
		t.Fatalf("Settle: %v", err)
	}

	acc := loadAccount(t, db, userID)
	if acc.TrialBalance != 0 || acc.BetaBalance != 0 || acc.SubscriptionBalance != 7 || acc.TopupBalance != 10 {
		t.Fatalf("got trial=%d beta=%d subscription=%d topup=%d, want 0/0/7/10",
			acc.TrialBalance, acc.BetaBalance, acc.SubscriptionBalance, acc.TopupBalance)
	}
}

func TestSettleSpendsTrialBeforeAPartlyLeftBetaPoolThatExpiresFirst(t *testing.T) {
	db := sqlitextest.Open(t)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 10, 10)
	start := time.Now()
	soon := start.Add(time.Hour)
	mustGrantBeta(t, db, userID, 1, 6, start, &soon)
	mustGrantTrial(t, db, userID, 5, 10*time.Hour)

	if err := NewLedger(db).Settle(context.Background(), userID, "translate_sentence", 8); err != nil {
		t.Fatalf("Settle: %v", err)
	}

	acc := loadAccount(t, db, userID)
	if acc.TrialBalance != 0 || acc.BetaBalance != 3 || acc.SubscriptionBalance != 10 || acc.TopupBalance != 10 {
		t.Fatalf("got trial=%d beta=%d subscription=%d topup=%d, want 0/3/10/10",
			acc.TrialBalance, acc.BetaBalance, acc.SubscriptionBalance, acc.TopupBalance)
	}
}

func TestSettleOverrunWithBetaOverdrawsTopupOrWritesOffAfterTrial(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	ctx := context.Background()
	start := time.Now()
	exp := start.Add(time.Hour)

	// No trial draw: the remainder after beta and subscription overdraws top-up.
	plain := "u-" + t.Name() + "-plain"
	seedCreditUser(t, db, plain)
	mustGrantBeta(t, db, plain, 1, 4, start, &exp)
	if err := ledger.Settle(ctx, plain, "translate_sentence", 10); err != nil {
		t.Fatalf("Settle: %v", err)
	}
	if acc := loadAccount(t, db, plain); acc.BetaBalance != 0 || acc.TopupBalance != -6 {
		t.Errorf("plain: beta=%d topup=%d, want 0/-6", acc.BetaBalance, acc.TopupBalance)
	}

	// The trial pays part and top-up is empty: the remainder is written off.
	off := "u-" + t.Name() + "-off"
	seedCreditUser(t, db, off)
	seedPaidPools(t, db, off, 2, -1)
	mustGrantTrial(t, db, off, 3, time.Hour)
	mustGrantBeta(t, db, off, 2, 4, start, &exp)
	if err := ledger.Settle(ctx, off, "translate_sentence", 20); err != nil {
		t.Fatalf("Settle: %v", err)
	}
	acc := loadAccount(t, db, off)
	if acc.TrialBalance != 0 || acc.BetaBalance != 0 || acc.SubscriptionBalance != 0 || acc.TopupBalance != -1 {
		t.Errorf("write-off: trial=%d beta=%d subscription=%d topup=%d, want 0/0/0/-1",
			acc.TrialBalance, acc.BetaBalance, acc.SubscriptionBalance, acc.TopupBalance)
	}
	if row := lastLedgerRow(t, db, off, TypeSettle); row.Amount != -9 {
		t.Errorf("SETTLE amount = %d, want -9 (trial, beta and subscription removed)", row.Amount)
	}
}

func TestSettlePartialBetaSpendRecordsRemainingBalances(t *testing.T) {
	db := sqlitextest.Open(t)
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 5, 7)
	start := time.Now()
	exp := start.Add(time.Hour)
	mustGrantBeta(t, db, userID, 1, 20, start, &exp)

	if err := NewLedger(db).Settle(context.Background(), userID, "translate_sentence", 8); err != nil {
		t.Fatalf("Settle: %v", err)
	}

	row := lastLedgerRow(t, db, userID, TypeSettle)
	if row.Amount != -8 || row.BalanceAfter != 24 || row.TotalBalanceAfter == nil || *row.TotalBalanceAfter != 24 {
		t.Fatalf("SETTLE row = amount %d balance_after %d total %v, want -8/24/24", row.Amount, row.BalanceAfter, row.TotalBalanceAfter)
	}
}

func TestBalanceAndPoolsCountBetaUntilItsExpiry(t *testing.T) {
	db, userID, start, exp := betaUser(t)
	ledger := NewLedger(db)
	ctx := context.Background()
	mustGrantBeta(t, db, userID, 1, 30, start, &exp)

	setClock(t, exp.Add(-time.Second))
	if got, err := ledger.Balance(ctx, userID); err != nil || got != 30 {
		t.Fatalf("Balance before expiry = %d, %v, want 30", got, err)
	}
	set, err := ledger.PoolSet(ctx, userID)
	if err != nil || set.Beta != 30 || set.BetaExpiresAt.Unix() != exp.Unix() {
		t.Fatalf("PoolSet before expiry = %+v, %v", set, err)
	}

	setClock(t, exp)
	if got, err := ledger.Balance(ctx, userID); err != nil || got != 0 {
		t.Fatalf("Balance at expiry = %d, %v, want 0", got, err)
	}
	set, err = ledger.PoolSet(ctx, userID)
	if err != nil || set.Beta != 0 || !set.BetaExpiresAt.IsZero() {
		t.Fatalf("PoolSet at expiry = %+v, %v, want zero beta and no expiry", set, err)
	}
}
