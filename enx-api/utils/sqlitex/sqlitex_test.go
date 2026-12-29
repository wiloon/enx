package sqlitex

import (
	"context"
	platformsqlitex "enx-api/platform/sqlitex"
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

	initializeRepairFixture(t, dbPath)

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

// ADR-059 Decision 5: lookup_events replaced dictionary_lookup_quota, and an
// existing database's quota table is dropped, not migrated.
func TestInitDropsTheOldLookupQuotaTable(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "enx-sqlitex-drop-quota-test.db")
	old, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := old.Exec(`CREATE TABLE dictionary_lookup_quota (user_id TEXT, date TEXT, count INTEGER)`).Error; err != nil {
		t.Fatal(err)
	}
	if sqlDB, err := old.DB(); err == nil {
		_ = sqlDB.Close()
	}

	initializeRepairFixture(t, dbPath)

	if DB.Migrator().HasTable("dictionary_lookup_quota") {
		t.Fatal("dictionary_lookup_quota still exists after Init")
	}
}

// ADR-076 Decision 1: feedback replaced page_reports, whose test rows are
// dropped, not migrated.
func TestInitReplacesPageReportsWithFeedback(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "enx-sqlitex-drop-page-reports-test.db")
	old, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := old.Exec(`CREATE TABLE page_reports (id TEXT PRIMARY KEY, user_id TEXT, url TEXT)`).Error; err != nil {
		t.Fatal(err)
	}
	if sqlDB, err := old.DB(); err == nil {
		_ = sqlDB.Close()
	}

	initializeRepairFixture(t, dbPath)

	if DB.Migrator().HasTable("page_reports") {
		t.Fatal("page_reports still exists after Init")
	}
	if !DB.Migrator().HasTable("feedback") {
		t.Fatal("Init did not create feedback")
	}
}

// The DSN pragmas are parsed by the sqlite driver (glebarez/go-sqlite on top
// of modernc.org/sqlite). A driver upgrade that stops honoring the
// "_pragma=" query syntax would silently drop WAL and busy_timeout, which the
// credit ledger's concurrent writers depend on (see the comment in Init).
func TestInitAppliesDSNPragmas(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "enx-sqlitex-pragma-test.db")

	initializeRepairFixture(t, dbPath)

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

	initializeRepairFixture(t, dbPath)

	if DB == nil {
		t.Fatal("expected Init to set the package-level DB even with a missing parent dir")
	}
	if _, err := os.Stat(filepath.Dir(dbPath)); err != nil {
		t.Errorf("expected Init to create the parent directory: %v", err)
	}
}

// repairWordsTableDDLIfNeeded's fast path: a freshly created words table has
// no inline "--" comments in its sqlite_master DDL, so it should return nil
// immediately without attempting the rebuild.
func TestMigrateWordsEnglishNoCaseNoopWhenMigrated(t *testing.T) {
	Init(filepath.Join(t.TempDir(), "enx-repair-test.db"))

	if err := migrateWordsEnglishNoCase(); err != nil {
		t.Errorf("unexpected error on an already-migrated words table: %v", err)
	}
}

// Words cached from ECDICT before ecdict.CleanPhonetic existed get their
// corrupted long schwa repaired; every other row, updated_at included, is
// left alone.
func TestCleanCachedEcdictPhonetics(t *testing.T) {
	Init(filepath.Join(t.TempDir(), "enx-phonetic-test.db"))

	pron := func(s string) *string { return &s }
	rows := []Word{
		{Id: "w1", English: "universally", Pronunciation: pron(`ju:ni'v\\:sәli`), CreatedAt: 1, UpdatedAt: 1},
		{Id: "w2", English: "nurse", Pronunciation: pron("nә:s"), CreatedAt: 1, UpdatedAt: 1},
		{Id: "w3", English: "nothing", CreatedAt: 1, UpdatedAt: 1},
	}
	if err := DB.Create(&rows).Error; err != nil {
		t.Fatalf("seed words: %v", err)
	}

	if err := cleanCachedEcdictPhonetics(); err != nil {
		t.Fatalf("cleanCachedEcdictPhonetics: %v", err)
	}

	want := map[string]*string{"w1": pron("ju:ni'vә:sәli"), "w2": pron("nә:s"), "w3": nil}
	for id, wantPron := range want {
		var w Word
		if err := DB.First(&w, "id = ?", id).Error; err != nil {
			t.Fatalf("read %s: %v", id, err)
		}
		switch {
		case wantPron == nil && w.Pronunciation != nil:
			t.Errorf("%s pronunciation = %q, want NULL", id, *w.Pronunciation)
		case wantPron != nil && (w.Pronunciation == nil || *w.Pronunciation != *wantPron):
			t.Errorf("%s pronunciation = %v, want %q", id, w.Pronunciation, *wantPron)
		}
		if w.UpdatedAt != 1 {
			t.Errorf("%s updated_at = %d, want it untouched", id, w.UpdatedAt)
		}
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
	if _, err := InitWithLogLevel(path, "error"); err != nil {
		t.Fatal(err)
	}
	if _, err := MigrateWebhookReceipts(DB); err != nil {
		t.Fatal(err)
	}
	if _, err := MigrateSubscriptionOwnership(DB); err != nil {
		t.Fatal(err)
	}
	if _, err := MigrateCreditProvenance(DB); err != nil {
		t.Fatal(err)
	}
	if _, err := MigrateDeletionGates(DB); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"sub_one", "sub_two"} {
		if err := DB.Exec("INSERT INTO subscriptions (stripe_subscription_id, stripe_customer_id, status, created_at, updated_at) VALUES (?, 'cus_shared', 'active', 1, 1)", id).Error; err != nil {
			t.Fatal(err)
		}
	}
	if _, err := InitWithLogLevel(path, "error"); err != nil {
		t.Fatal(err)
	}
	var count int64
	if err := DB.Raw("SELECT count(*) FROM subscriptions WHERE stripe_customer_id = 'cus_shared'").Scan(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("got %d subscriptions, want 2", count)
	}
	if err := DB.Exec("INSERT INTO subscriptions (stripe_subscription_id, stripe_customer_id, status, created_at, updated_at) VALUES ('sub_three', 'cus_shared', 'active', 1, 1)").Error; err != nil {
		t.Fatalf("customer must remain non-unique: %v", err)
	}
}

// initializeRepairFixture tests non-billing historical table repairs in isolation.
func initializeRepairFixture(t *testing.T, path string) {
	t.Helper()
	if err := initDatabase(path, "error"); err != nil {
		t.Fatal(err)
	}
	if err := InitializeBillingSchema(DB); err != nil {
		t.Fatal(err)
	}
}

func TestWithoutLoggedValuesWrapsSessionLogger(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Default})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeDB(t, db) })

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

		err := initDatabase(filepath.Join(blocker, "enx.db"), "error")
		var dirErr *platformsqlitex.CreateDirError
		if !errors.As(err, &dirErr) || !strings.Contains(err.Error(), "create database directory") {
			t.Fatalf("initDatabase = %v, want *platformsqlitex.CreateDirError", err)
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

		err := initDatabase(dirPath, "error")
		if DB != nil && DB != sentinel {
			if sqlDB, dbErr := DB.DB(); dbErr == nil {
				_ = sqlDB.Close()
			}
		}
		if err == nil || !strings.Contains(err.Error(), "open database") {
			t.Fatalf("initDatabase = %v, want open database error", err)
		}
		if DB == nil {
			t.Fatal("global DB is nil on GORM open error; want non-nil handle from gorm.Open")
		}
		if DB == sentinel {
			t.Fatal("global DB was not updated on GORM open error")
		}
	})
}

func TestInitMigratesExistingUsersTableWithNullableTokensRevokedAt(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "enx-sqlitex-tokens-revoked-at.db")
	old, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := old.Exec(`CREATE TABLE users (id TEXT PRIMARY KEY, auth_subject TEXT, name TEXT, email TEXT, status TEXT)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := old.Exec(`CREATE UNIQUE INDEX idx_users_auth_subject ON users(auth_subject)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := old.Exec(`INSERT INTO users (id, auth_subject, name, email, status) VALUES ('u1', 'logto_1', 'Pat', 'pat@example.com', 'active')`).Error; err != nil {
		t.Fatal(err)
	}
	if sqlDB, err := old.DB(); err == nil {
		_ = sqlDB.Close()
	}

	initializeRepairFixture(t, dbPath)

	if !DB.Migrator().HasColumn("users", "tokens_revoked_at") {
		t.Fatal("users.tokens_revoked_at column was not added")
	}
	var got struct {
		Name            string
		TokensRevokedAt *int64
	}
	if err := DB.Raw(`SELECT name, tokens_revoked_at FROM users WHERE id = 'u1'`).Scan(&got).Error; err != nil {
		t.Fatal(err)
	}
	if got.Name != "Pat" || got.TokensRevokedAt != nil {
		t.Fatalf("migrated row = %+v, want name=Pat and NULL tokens_revoked_at", got)
	}
}
