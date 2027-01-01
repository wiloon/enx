package sqlitex

import (
	"context"
	platformsqlitex "enx-api/platform/sqlitex"
	"enx-api/schema/testdata/sqlitefixture"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestTableNames(t *testing.T) {
	cases := []struct {
		name  string
		table string
	}{
		{name: "Word", table: (Word{}).TableName()},
		{name: "UserDict", table: (UserDict{}).TableName()},
		{name: "Session", table: (Session{}).TableName()},
		{name: "SyncState", table: (SyncState{}).TableName()},
		{name: "Subscription", table: (Subscription{}).TableName()},
		{name: "CreditAccount", table: (CreditAccount{}).TableName()},
		{name: "CreditTransaction", table: (CreditTransaction{}).TableName()},
		{name: "LookupEvent", table: (LookupEvent{}).TableName()},
	}
	want := map[string]string{
		"Word":              "words",
		"UserDict":          "user_dicts",
		"Session":           "sessions",
		"SyncState":         "sync_state",
		"Subscription":      "subscriptions",
		"CreditAccount":     "credit_accounts",
		"CreditTransaction": "credit_transactions",
		"LookupEvent":       "lookup_events",
	}
	for _, c := range cases {
		if c.table != want[c.name] {
			t.Errorf("%s.TableName() = %q, want %q", c.name, c.table, want[c.name])
		}
	}
}

func TestInitCreatesDatabaseAndMigratesSchema(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "enx-sqlitex-init-test.db")

	mustInitWithLogLevel(t, dbPath)

	if DB == nil {
		t.Fatal("expected Init to set the package-level DB")
	}

	for _, table := range []string{
		"users", "words", "user_dicts", "sessions", "sync_state",
		"subscriptions", "credit_accounts", "credit_transactions", "lookup_events",
		"active_users_daily", "referral_codes", "referrals",
		"ai_english_definitions",
	} {
		if !DB.Migrator().HasTable(table) {
			t.Errorf("expected AutoMigrate to create table %q", table)
		}
	}

	if _, err := os.Stat(dbPath); err != nil {
		t.Errorf("expected the db file to exist at %s: %v", dbPath, err)
	}
}

// The DSN pragmas are parsed by the sqlite driver (glebarez/go-sqlite on top
// of modernc.org/sqlite). A driver upgrade that stops honoring the
// "_pragma=" query syntax would silently drop WAL and busy_timeout, which the
// credit ledger's concurrent writers depend on (see the comment in Init).
func TestInitAppliesDSNPragmas(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "enx-sqlitex-pragma-test.db")

	mustInitWithLogLevel(t, dbPath)

	if DB == nil {
		t.Fatal("expected Init to set the package-level DB")
	}

	var journalMode string
	if err := DB.Raw("PRAGMA journal_mode").Scan(&journalMode).Error; err != nil {
		t.Fatalf("PRAGMA journal_mode: %v", err)
	}
	if journalMode != "wal" {
		t.Errorf("journal_mode = %q, want %q", journalMode, "wal")
	}

	var busyTimeout int
	if err := DB.Raw("PRAGMA busy_timeout").Scan(&busyTimeout).Error; err != nil {
		t.Fatalf("PRAGMA busy_timeout: %v", err)
	}
	if busyTimeout != 10000 {
		t.Errorf("busy_timeout = %d, want 10000", busyTimeout)
	}

	// synchronous: 0=OFF, 1=NORMAL, 2=FULL, 3=EXTRA.
	var synchronous int
	if err := DB.Raw("PRAGMA synchronous").Scan(&synchronous).Error; err != nil {
		t.Fatalf("PRAGMA synchronous: %v", err)
	}
	if synchronous != 1 {
		t.Errorf("synchronous = %d, want 1 (NORMAL)", synchronous)
	}
}

func TestInitCreatesMissingParentDirectory(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "nested", "dir", "enx.db")

	mustInitWithLogLevel(t, dbPath)

	if DB == nil {
		t.Fatal("expected Init to set the package-level DB even with a missing parent dir")
	}
	if _, err := os.Stat(filepath.Dir(dbPath)); err != nil {
		t.Errorf("expected Init to create the parent directory: %v", err)
	}
}

// Only debug traces every statement; production (info) keeps slow queries
// and errors.
func TestSQLLogLevel(t *testing.T) {
	cases := map[string]logger.LogLevel{
		"debug": logger.Info,
		"Debug": logger.Info,
		"info":  logger.Warn,
		"error": logger.Warn,
		"":      logger.Warn,
	}
	for level, want := range cases {
		if got := SQLLogLevel(level); got != want {
			t.Errorf("SQLLogLevel(%q) = %v, want %v", level, got, want)
		}
	}
}

func TestCutoverInitPreservesMigratedBillingSchema(t *testing.T) {
	path := filepath.Join(t.TempDir(), "billing.db")
	db := mustInitWithLogLevel(t, path)
	if _, err := MigrateWebhookReceipts(db); err != nil {
		t.Fatal(err)
	}
	if _, err := MigrateSubscriptionOwnership(db); err != nil {
		t.Fatal(err)
	}
	if _, err := MigrateCreditProvenance(db); err != nil {
		t.Fatal(err)
	}
	if _, err := MigrateDeletionGates(db); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"sub_one", "sub_two"} {
		if err := db.Exec("INSERT INTO subscriptions (stripe_subscription_id, stripe_customer_id, status, created_at, updated_at) VALUES (?, 'cus_shared', 'active', 1, 1)", id).Error; err != nil {
			t.Fatal(err)
		}
	}
	sqlitefixture.Close(t, db)
	db = mustInitWithLogLevel(t, path)
	var count int64
	if err := db.Raw("SELECT count(*) FROM subscriptions WHERE stripe_customer_id = 'cus_shared'").Scan(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("got %d subscriptions, want 2", count)
	}
	if err := db.Exec("INSERT INTO subscriptions (stripe_subscription_id, stripe_customer_id, status, created_at, updated_at) VALUES ('sub_three', 'cus_shared', 'active', 1, 1)").Error; err != nil {
		t.Fatalf("customer must remain non-unique: %v", err)
	}
}

func TestWithoutLoggedValuesWrapsSessionLogger(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Default})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlitefixture.Close(t, db) })

	filtered := WithoutLoggedValues(db)
	pf, ok := filtered.Logger.(interface {
		ParamsFilter(context.Context, string, ...interface{}) (string, []interface{})
	})
	if !ok {
		t.Fatalf("WithoutLoggedValues logger %T does not implement ParamsFilter", filtered.Logger)
	}
	if sql, params := pf.ParamsFilter(context.Background(), "SELECT ?", "secret"); sql != "SELECT ?" || params != nil {
		t.Errorf("ParamsFilter = (%q, %v), want masked params", sql, params)
	}
}

func TestInitDatabaseGlobalDBSemanticsOnErrors(t *testing.T) {
	t.Run("mkdir failure preserves prior DB", func(t *testing.T) {
		blocker := filepath.Join(t.TempDir(), "not-a-dir")
		if err := os.WriteFile(blocker, []byte("x"), 0644); err != nil {
			t.Fatal(err)
		}
		previous := DB
		sentinel := &gorm.DB{}
		DB = sentinel
		t.Cleanup(func() { DB = previous })

		_, err := openDatabase(filepath.Join(blocker, "enx.db"), "error")
		var dirErr *platformsqlitex.CreateDirError
		if !errors.As(err, &dirErr) || !strings.Contains(err.Error(), "create database directory") {
			t.Fatalf("openDatabase = %v, want *platformsqlitex.CreateDirError", err)
		}
		if DB != sentinel {
			t.Fatalf("global DB changed on mkdir failure: got %p, want %p", DB, sentinel)
		}
	})

	t.Run("open error overwrites global DB", func(t *testing.T) {
		dirPath := t.TempDir()
		previous := DB
		sentinel := &gorm.DB{}
		DB = sentinel
		t.Cleanup(func() { DB = previous })

		_, err := openDatabase(dirPath, "error")
		if DB != nil && DB != sentinel {
			if sqlDB, dbErr := DB.DB(); dbErr == nil {
				_ = sqlDB.Close()
			}
		}
		if err == nil || !strings.Contains(err.Error(), "open database") {
			t.Fatalf("openDatabase = %v, want open database error", err)
		}
		if DB == nil {
			t.Fatal("global DB is nil on GORM open error; want non-nil handle from gorm.Open")
		}
		if DB == sentinel {
			t.Fatal("global DB was not updated on GORM open error")
		}
	})
}

func TestInit_ReturnsOpenErrors(t *testing.T) {
	file := filepath.Join(t.TempDir(), "not-a-dir")
	if err := os.WriteFile(file, nil, 0o644); err != nil {
		t.Fatal(err)
	}

	if _, err := runInitWithLogLevel(t, filepath.Join(file, "enx.db"), "warn"); err == nil {
		t.Fatal("Init under a file succeeded, want an error")
	}
}

func TestInit_PanicsWhenInitialisationFails(t *testing.T) {
	prev := DB
	t.Cleanup(func() { DB = prev })
	file := filepath.Join(t.TempDir(), "not-a-dir")
	if err := os.WriteFile(file, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if recover() == nil {
			t.Fatal("Init did not panic")
		}
	}()
	Init(filepath.Join(file, "enx.db"))
}
