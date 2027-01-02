package adapters_test

import (
	"context"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/referral/adapters"
	"enx-api/repo"
	"enx-api/schema"
	"enx-api/schema/schematest"
	"enx-api/utils/sqlitex"
)

func TestReferralAccountsExistsUntilTheAccountIsDeleted(t *testing.T) {
	db := schematest.Open(t)
	ctx := context.Background()
	schematest.SeedAccount(t, db, "alice", "alice@example.com")
	schematest.SeedAccount(t, db, "dora", "dora@example.com")
	if err := (repo.Accounts{}).SetStatus(ctx, "dora", account.StatusDisabled); err != nil {
		t.Fatal(err)
	}
	accounts := adapters.ReferralAccounts{}

	for _, id := range []string{"alice", "dora"} {
		if ok, err := accounts.Exists(ctx, id); err != nil || !ok {
			t.Fatalf("Exists(%s) = %v, %v; want true (a disabled account still exists)", id, ok, err)
		}
	}
	if err := (repo.Accounts{}).DeleteData(ctx, "alice"); err != nil {
		t.Fatalf("DeleteData: %v", err)
	}
	if ok, err := accounts.Exists(ctx, "alice"); err != nil || ok {
		t.Fatalf("Exists after deletion = %v, %v; want false", ok, err)
	}

	if err := sqlitex.DB.Migrator().DropTable(&schema.User{}); err != nil {
		t.Fatal(err)
	}
	if _, err := accounts.Exists(ctx, "dora"); err == nil {
		t.Fatal("Exists without a users table succeeded, want the lookup error")
	}
}

func TestReferralAccountsTrialUsedByAnotherAccountWithRealStore(t *testing.T) {
	db := schematest.Open(t)
	ctx := context.Background()
	hash := account.NewEmailHMAC("adapters-test").Of
	trials := repo.TrialGrants{Hash: hash}
	accounts := adapters.ReferralAccounts{Trials: trials}
	schematest.SeedAccount(t, db, "fresh", "fresh@example.com")
	schematest.SeedAccount(t, db, "again", "Again@example.com")
	if err := trials.Record(ctx, hash(" again@EXAMPLE.com"), "deleted-account", time.Now()); err != nil {
		t.Fatal(err)
	}

	for id, want := range map[string]bool{"fresh": false, "again": true} {
		got, err := accounts.TrialUsedByAnotherAccount(ctx, id)
		if err != nil || got != want {
			t.Errorf("%s: TrialUsedByAnotherAccount = %v, %v; want %v", id, got, err, want)
		}
	}

	if err := sqlitex.DB.Migrator().DropTable(&schema.TrialGrant{}); err != nil {
		t.Fatal(err)
	}
	if got, err := accounts.TrialUsedByAnotherAccount(ctx, "again"); err == nil || got {
		t.Fatalf("after dropping trial_grants = %v, %v; want false and the lookup error", got, err)
	}
}
