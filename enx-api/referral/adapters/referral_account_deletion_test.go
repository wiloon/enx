package adapters_test

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/referral/adapters"
	"enx-api/repo"
	"enx-api/schema"
	"enx-api/utils/sqlitex"
)

// newAccountDB opens a fresh database with the full schema, as deletion
// touches nearly every table.
func newAccountDB(t *testing.T) {
	t.Helper()
	prev := sqlitex.DB
	if _, err := sqlitex.InitWithLogLevel(filepath.Join(t.TempDir(), "account.db"), "warn"); err != nil {
		t.Fatal(err)
	}
	if sqlitex.DB == nil || sqlitex.DB == prev {
		t.Fatal("sqlitex.DB was not opened")
	}
	t.Cleanup(func() { sqlitex.DB = prev })
}

func seedAccount(t *testing.T, id, email string) {
	t.Helper()
	if err := sqlitex.DB.Create(&schema.User{
		Id: id, AuthSubject: "user_" + id, Name: id, Email: email, Status: "active", CreatedAt: time.Now(),
	}).Error; err != nil {
		t.Fatal(err)
	}
}

func TestReferralAccountsExistsUntilTheAccountIsDeleted(t *testing.T) {
	newAccountDB(t)
	ctx := context.Background()
	seedAccount(t, "alice", "alice@example.com")
	seedAccount(t, "dora", "dora@example.com")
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
	newAccountDB(t)
	ctx := context.Background()
	hash := account.NewEmailHMAC("adapters-test").Of
	trials := repo.TrialGrants{Hash: hash}
	accounts := adapters.ReferralAccounts{Trials: trials}
	seedAccount(t, "fresh", "fresh@example.com")
	seedAccount(t, "again", "Again@example.com")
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
