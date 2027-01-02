package credit

import (
	"context"
	"errors"
	"testing"

	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func TestGrantAdminAddsToTopupPoolWithReason(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	ctx := context.Background()
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 50, 10)

	if err := ledger.GrantAdmin(ctx, userID, 25, "support comp for outage"); err != nil {
		t.Fatalf("GrantAdmin: %v", err)
	}

	acc := loadAccount(t, db, userID)
	if acc.TopupBalance != 35 || acc.SubscriptionBalance != 50 {
		t.Fatalf("got topup=%d subscription=%d, want topup=35 subscription=50", acc.TopupBalance, acc.SubscriptionBalance)
	}
	row := lastLedgerRow(t, db, userID)
	if row.Type != TypeGrantAdmin || row.Amount != 25 || row.BalanceAfter != 35 || row.Note != "support comp for outage" {
		t.Fatalf("ledger row = %+v, want GRANT_ADMIN +25 balanceAfter=35 with the reason as note", row)
	}
}

func TestGrantAdminRejectsNonPositiveAmountOrEmptyReason(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	ctx := context.Background()
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 50, 10)

	for _, tc := range []struct {
		amount int64
		note   string
	}{{0, "reason"}, {-5, "reason"}, {10, ""}} {
		if err := ledger.GrantAdmin(ctx, userID, tc.amount, tc.note); err == nil {
			t.Fatalf("GrantAdmin(%d, %q) = nil, want an error", tc.amount, tc.note)
		}
	}
	if acc := loadAccount(t, db, userID); acc.TopupBalance != 10 {
		t.Fatalf("topup = %d, want 10 (unchanged)", acc.TopupBalance)
	}
}

func TestGrantAdminCapsOneGrantAtMaxAdminGrantAmount(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	ctx := context.Background()
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 0, 0)

	if err := ledger.GrantAdmin(ctx, userID, 10001, "typo"); !errors.Is(err, ErrAdminGrantExceedsLimit) {
		t.Fatalf("GrantAdmin(10001) = %v, want ErrAdminGrantExceedsLimit", err)
	}
	if acc := loadAccount(t, db, userID); acc.TopupBalance != 0 {
		t.Fatalf("topup = %d after a rejected grant, want 0 (unchanged)", acc.TopupBalance)
	}

	if err := ledger.GrantAdmin(ctx, userID, 10000, "largest single grant"); err != nil {
		t.Fatalf("GrantAdmin(10000): %v", err)
	}
	if acc := loadAccount(t, db, userID); acc.TopupBalance != 10000 {
		t.Fatalf("topup = %d, want 10000", acc.TopupBalance)
	}
}

func TestDeductAdminIsNotCappedAtMaxAdminGrantAmount(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	ctx := context.Background()
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 0, 50000)

	if err := ledger.DeductAdmin(ctx, userID, 40000, "undo a mistaken large grant"); err != nil {
		t.Fatalf("DeductAdmin(40000): %v", err)
	}
	if acc := loadAccount(t, db, userID); acc.TopupBalance != 10000 {
		t.Fatalf("topup = %d, want 10000", acc.TopupBalance)
	}
}

func TestDeductAdminTakesFromTopupPoolAndMayGoNegative(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	ctx := context.Background()
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 50, 10)

	if err := ledger.DeductAdmin(ctx, userID, 30, "comp granted twice by mistake"); err != nil {
		t.Fatalf("DeductAdmin: %v", err)
	}

	acc := loadAccount(t, db, userID)
	if acc.TopupBalance != -20 || acc.SubscriptionBalance != 50 {
		t.Fatalf("got topup=%d subscription=%d, want topup=-20 subscription=50", acc.TopupBalance, acc.SubscriptionBalance)
	}
	row := lastLedgerRow(t, db, userID)
	if row.Type != TypeDeductAdmin || row.Amount != -30 || row.BalanceAfter != -20 || row.Note != "comp granted twice by mistake" {
		t.Fatalf("ledger row = %+v, want DEDUCT_ADMIN -30 balanceAfter=-20 with the reason as note", row)
	}
}

func TestDeductAdminRejectsNonPositiveAmountOrEmptyReason(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := NewLedger(db)
	ctx := context.Background()
	userID := "u-" + t.Name()
	seedCreditUser(t, db, userID)
	seedPaidPools(t, db, userID, 50, 10)

	for _, tc := range []struct {
		amount int64
		note   string
	}{{0, "reason"}, {-5, "reason"}, {10, ""}} {
		if err := ledger.DeductAdmin(ctx, userID, tc.amount, tc.note); err == nil {
			t.Fatalf("DeductAdmin(%d, %q) = nil, want an error", tc.amount, tc.note)
		}
	}
	if acc := loadAccount(t, db, userID); acc.TopupBalance != 10 {
		t.Fatalf("topup = %d, want 10 (unchanged)", acc.TopupBalance)
	}
}

// lastLedgerRow is userID's newest ledger row, of type typ when one is given.
func lastLedgerRow(t *testing.T, db *gorm.DB, userID string, typ ...string) sqlitex.CreditTransaction {
	t.Helper()
	var row sqlitex.CreditTransaction
	q := db.Where("user_id = ?", userID)
	if len(typ) > 0 {
		q = q.Where("type = ?", typ[0])
	}
	if err := q.Order("created_at DESC, rowid DESC").First(&row).Error; err != nil {
		t.Fatalf("load last ledger row: %v", err)
	}
	return row
}
