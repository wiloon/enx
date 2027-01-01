package schema

import (
	"enx-api/schema/testdata/sqlitefixture"
	"path/filepath"
	"testing"
)

// ADR-059 Decision 5: lookup_events replaced dictionary_lookup_quota, and an
// existing database's quota table is dropped, not migrated.
func TestMigrateDropsTheOldLookupQuotaTable(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "enx-sqlitex-drop-quota-test.db")
	db := sqlitefixture.Open(t, dbPath, "")
	if err := db.Exec(`CREATE TABLE dictionary_lookup_quota (user_id TEXT, date TEXT, count INTEGER)`).Error; err != nil {
		t.Fatal(err)
	}

	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}

	if db.Migrator().HasTable("dictionary_lookup_quota") {
		t.Fatal("dictionary_lookup_quota still exists after Migrate")
	}
}

// ADR-076 Decision 1: feedback replaced page_reports, whose test rows are
// dropped, not migrated.
func TestMigrateReplacesPageReportsWithFeedback(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "enx-sqlitex-drop-page-reports-test.db")
	db := sqlitefixture.Open(t, dbPath, "")
	if err := db.Exec(`CREATE TABLE page_reports (id TEXT PRIMARY KEY, user_id TEXT, url TEXT)`).Error; err != nil {
		t.Fatal(err)
	}

	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}

	if db.Migrator().HasTable("page_reports") {
		t.Fatal("page_reports still exists after Migrate")
	}
	if !db.Migrator().HasTable("feedback") {
		t.Fatal("Migrate did not create feedback")
	}
}

// repairWordsTableDDLIfNeeded's fast path: a freshly created words table has
// no inline "--" comments in its sqlite_master DDL, so it should return nil
// immediately without attempting the rebuild.
func TestMigrateWordsEnglishNoCaseNoopWhenMigrated(t *testing.T) {
	db := sqlitefixture.Open(t, filepath.Join(t.TempDir(), "enx-repair-test.db"), "")
	if err := db.AutoMigrate(&Word{}); err != nil {
		t.Fatal(err)
	}

	if err := migrateWordsEnglishNoCase(db); err != nil {
		t.Errorf("unexpected error on an already-migrated words table: %v", err)
	}
}

// Words cached from ECDICT before ecdict.CleanPhonetic existed get their
// corrupted long schwa repaired; every other row, updated_at included, is
// left alone.
func TestCleanCachedEcdictPhonetics(t *testing.T) {
	db := sqlitefixture.Open(t, filepath.Join(t.TempDir(), "enx-phonetic-test.db"), "")
	if err := db.AutoMigrate(&Word{}); err != nil {
		t.Fatal(err)
	}

	pron := func(s string) *string { return &s }
	rows := []Word{
		{Id: "w1", English: "universally", Pronunciation: pron(`ju:ni'v\\:sәli`), CreatedAt: 1, UpdatedAt: 1},
		{Id: "w2", English: "nurse", Pronunciation: pron("nә:s"), CreatedAt: 1, UpdatedAt: 1},
		{Id: "w3", English: "nothing", CreatedAt: 1, UpdatedAt: 1},
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatalf("seed words: %v", err)
	}

	if err := cleanCachedEcdictPhonetics(db); err != nil {
		t.Fatalf("cleanCachedEcdictPhonetics: %v", err)
	}

	want := map[string]*string{"w1": pron("ju:ni'vә:sәli"), "w2": pron("nә:s"), "w3": nil}
	for id, wantPron := range want {
		var w Word
		if err := db.First(&w, "id = ?", id).Error; err != nil {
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

func TestMigrateMigratesExistingUsersTableWithNullableTokensRevokedAt(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "enx-sqlitex-tokens-revoked-at.db")
	db := sqlitefixture.Open(t, dbPath, "")
	sqlitefixture.Exec(t, db,
		`CREATE TABLE users (id TEXT PRIMARY KEY, auth_subject TEXT, name TEXT, email TEXT, status TEXT)`,
		`CREATE UNIQUE INDEX idx_users_auth_subject ON users(auth_subject)`,
		`INSERT INTO users (id, auth_subject, name, email, status) VALUES ('u1', 'logto_1', 'Pat', 'pat@example.com', 'active')`,
	)

	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}

	if !db.Migrator().HasColumn("users", "tokens_revoked_at") {
		t.Fatal("users.tokens_revoked_at column was not added")
	}
	if !db.Migrator().HasColumn("users", "registration_method") {
		t.Fatal("users.registration_method column was not added")
	}
	var got struct {
		Name               string
		TokensRevokedAt    *int64
		RegistrationMethod *string
	}
	if err := db.Raw(`SELECT name, tokens_revoked_at, registration_method FROM users WHERE id = 'u1'`).Scan(&got).Error; err != nil {
		t.Fatal(err)
	}
	if got.Name != "Pat" || got.TokensRevokedAt != nil || got.RegistrationMethod != nil {
		t.Fatalf("migrated row = %+v, want name=Pat and NULL tokens_revoked_at and registration_method", got)
	}
}
