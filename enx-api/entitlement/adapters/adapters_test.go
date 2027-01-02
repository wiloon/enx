package adapters

import (
	"context"
	"errors"
	"testing"
	"time"

	"enx-api/billing/credit"
	"enx-api/dictionary"
	"enx-api/entitlement"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func TestBillingIsActiveSubscriber(t *testing.T) {
	db := sqlitextest.Open(t)
	for _, status := range []string{"active", "canceled", "none"} {
		if err := db.Exec("INSERT INTO users (id,accepted_subscription_id) VALUES (?,?)", status, "sub_"+status).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Exec("INSERT INTO subscriptions (stripe_subscription_id,user_id,stripe_customer_id,status,created_at,updated_at) VALUES (?,?,?,?,1,1)", "sub_"+status, status, "cus_"+status, status).Error; err != nil {
			t.Fatal(err)
		}
	}

	for user, want := range map[string]bool{"active": true, "canceled": false, "none": false, "no-row": false} {
		got, err := NewBilling(db, nil).IsActiveSubscriber(context.Background(), user)
		if err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("IsActiveSubscriber(%q) = %v, want %v", user, got, want)
		}
	}
}

func TestBillingTopupBalance(t *testing.T) {
	db := sqlitextest.Open(t)
	for _, a := range []sqlitex.CreditAccount{
		{UserId: "funded", TopupBalance: 40, UpdatedAt: 1},
		{UserId: "overdrawn", TopupBalance: -5, UpdatedAt: 1},
	} {
		if err := db.Create(&a).Error; err != nil {
			t.Fatal(err)
		}
	}
	for user, want := range map[string]int64{"funded": 40, "overdrawn": -5, "no-account": 0} {
		got, err := NewBilling(db, nil).TopupBalance(context.Background(), user)
		if err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("TopupBalance(%q) = %d, want %d", user, got, want)
		}
	}
}

func TestBillingTrialBalance(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := context.Background()
	for _, id := range []string{"trialist", "expired", "empty"} {
		if err := db.Exec("INSERT INTO users (id) VALUES (?)", id).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Transaction(func(tx *gorm.DB) error {
		_, err := credit.GrantTrialTx(tx, "trialist", "h:trialist", 100, time.Hour)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for user, want := range map[string]int64{"trialist": 100, "nobody": 0} {
		got, err := NewBilling(db, nil).TrialBalance(ctx, user)
		if err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("TrialBalance(%q) = %d, want %d", user, got, want)
		}
	}
}

func TestBillingTrialBalanceUsesTheHandleItWasBuiltOn(t *testing.T) {
	first := sqlitextest.Open(t)
	// Open points the global at the handle it opened last.
	second := sqlitextest.Open(t)
	for db, amount := range map[*gorm.DB]int64{first: 11, second: 22} {
		if err := db.Exec("INSERT INTO users (id) VALUES ('u1')").Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Transaction(func(tx *gorm.DB) error {
			_, err := credit.GrantTrialTx(tx, "u1", "h:u1", amount, time.Hour)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}

	got, err := NewBilling(first, nil).TrialBalance(context.Background(), "u1")
	if err != nil {
		t.Fatal(err)
	}
	if got != 11 {
		t.Errorf("TrialBalance = %d, want 11 from the first database", got)
	}
}

func TestBillingTopupBalanceUsesTheHandleItWasBuiltOn(t *testing.T) {
	first := sqlitextest.Open(t)
	// Open points the global at the handle it opened last.
	second := sqlitextest.Open(t)
	for db, balance := range map[*gorm.DB]int64{first: 11, second: 22} {
		if err := db.Create(&sqlitex.CreditAccount{UserId: "u1", TopupBalance: balance, UpdatedAt: 1}).Error; err != nil {
			t.Fatal(err)
		}
	}

	got, err := NewBilling(first, nil).TopupBalance(context.Background(), "u1")
	if err != nil {
		t.Fatal(err)
	}
	if got != 11 {
		t.Errorf("TopupBalance = %d, want 11 from the first database", got)
	}
}

type noSubscriptions struct{}

func (noSubscriptions) IsActiveSubscriber(context.Context, string) (bool, error) { return false, nil }

// ADR-123 Decision 4: through the production adapter, an unexpired beta pool
// makes a paid quota tier and lets the user on AI without the trial limits,
// whatever the top-up pool holds; an expired one counts as nothing, before
// any sweep.
func TestBetaPoolDecidesTierAndAIAccessUntilItExpires(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := context.Background()
	sqlitextest.SeedBetaAccounts(t, db, "beta-debt", "beta-expired", -5, 10)
	billing := NewBilling(db, noSubscriptions{})

	for user, want := range map[string]struct {
		tier dictionary.QuotaTier
		ai   entitlement.Status
	}{
		"beta-debt":    {dictionary.TierPaid, entitlement.Status{CanUseAI: true}},
		"beta-expired": {dictionary.TierFree, entitlement.Status{}},
	} {
		tier, err := dictionary.QuotaTierOf(ctx, billing, user)
		if err != nil || tier != want.tier {
			t.Errorf("%s: tier = %v, %v, want %v", user, tier, err, want.tier)
		}
		status, err := entitlement.NewService(billing).Status(ctx, user)
		if err != nil || status != want.ai {
			t.Errorf("%s: status = %+v, %v, want %+v", user, status, err, want.ai)
		}
	}
}

// The same account (a negative top-up pool, so only the beta pool can make it
// paid) is paid one second before its fixed expiry and free at the expiry
// second itself, with no sweep in between.
func TestBetaPoolStopsCountingAtItsExpiryInstant(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := context.Background()
	expiry, _ := sqlitextest.SeedBetaAccounts(t, db, "beta", "unused", -5, 10)
	billing := NewBilling(db, noSubscriptions{})

	for _, c := range []struct {
		at   time.Time
		want dictionary.QuotaTier
	}{
		{time.Unix(expiry-1, 0), dictionary.TierPaid},
		{time.Unix(expiry, 0), dictionary.TierFree},
	} {
		restore := credit.UseClock(func() time.Time { return c.at })
		tier, err := dictionary.QuotaTierOf(ctx, billing, "beta")
		restore()
		if err != nil || tier != c.want {
			t.Errorf("at %d (expiry %d): tier = %v, %v, want %v", c.at.Unix(), expiry, tier, err, c.want)
		}
	}
}

func TestFailedBetaReadLeavesTheTierUnknown(t *testing.T) {
	db := sqlitextest.Open(t)
	sqlitextest.SeedBetaAccounts(t, db, "u1", "unused", 0, 10)
	boom := errors.New("beta read failed")
	reads := 0
	// The top-up read is the first account read; the beta read is the second.
	if err := db.Callback().Query().Before("gorm:query").Register("test:fail_second_read", func(tx *gorm.DB) {
		if reads++; reads >= 2 {
			_ = tx.AddError(boom)
		}
	}); err != nil {
		t.Fatal(err)
	}

	tier, err := dictionary.QuotaTierOf(context.Background(), NewBilling(db, noSubscriptions{}), "u1")
	if !errors.Is(err, boom) || tier != dictionary.TierUnknown {
		t.Fatalf("tier = %v, %v, want TierUnknown and the beta read error", tier, err)
	}
	if reads != 2 {
		t.Errorf("account reads = %d, want 2 (top-up succeeded, beta failed)", reads)
	}
}
