package httpapi_test

import (
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"

	"enx-api/schema"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

// A database from before programs had join credits migrates at startup: the
// ended program still reports program_ended, an active program grants
// nothing until the owner replaces it, and history is untouched.
func TestPreChangeDatabaseMigratesAndKeepsHistory(t *testing.T) {
	var ledgerBefore []schema.CreditTransaction
	db := openPreChange(t, "join_credits", func(db *gorm.DB) { seedOldBeta(t, db, &ledgerBefore) })
	e := newEnvOn(t, db, "k")

	if code, body, _ := e.do(t, "GET", "/beta/invites/old-tok", "u2"); code != 200 || body["state"] != "program_ended" {
		t.Errorf("old preview = %d %v", code, body)
	}
	if code, body, _ := e.do(t, "POST", "/beta/invites/old-tok/claim", "u2"); code != 409 || body["code"] != "program_ended" {
		t.Errorf("old claim = %d %v", code, body)
	}
	if code, body, _ := e.do(t, "POST", "/beta/invites/live-tok/claim", "u2"); code != 503 || body["code"] != "unavailable" {
		t.Errorf("live claim = %d %v", code, body)
	}

	var granted, members, accounts int64
	for query, dest := range map[string]*int64{
		"SELECT credits_granted FROM beta_memberships WHERE id = 1": &granted,
		"SELECT COUNT(*) FROM beta_memberships":                     &members,
		"SELECT COUNT(*) FROM credit_accounts WHERE user_id = 'u2'": &accounts,
	} {
		if err := db.Raw(query).Scan(dest).Error; err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	var ledger []schema.CreditTransaction
	if err := db.Find(&ledger).Error; err != nil {
		t.Fatal(err)
	}
	if granted != 700 || !reflect.DeepEqual(ledger, ledgerBefore) || members != 1 || accounts != 0 {
		t.Errorf("history changed: credits_granted %d, ledger %v (was %v), memberships %d, u2 accounts %d", granted, ledger, ledgerBefore, members, accounts)
	}
}

func closeDB(t *testing.T, db interface{ DB() (*sql.DB, error) }) {
	t.Helper()
	sqlDB, err := db.DB()
	if err == nil {
		err = sqlDB.Close()
	}
	if err != nil {
		t.Fatal(err)
	}
}

// execSQL runs each statement on db, failing the test on the first error.
func execSQL(t *testing.T, db *gorm.DB, queries ...string) {
	t.Helper()
	for _, q := range queries {
		if err := db.Exec(q).Error; err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
}

// insertUserSQL inserts an active account for a pre-change schema.
func insertUserSQL(id, email string) string {
	return "INSERT INTO users (id, auth_subject, email, status, created_at) VALUES ('" + id + "', 'sub_" + id + "', '" + email + "', 'active', 1)"
}

// seedOldBeta seeds the pre-change beta rows and records the ledger it wrote.
func seedOldBeta(t *testing.T, db *gorm.DB, ledgerBefore *[]schema.CreditTransaction) {
	t.Helper()
	execSQL(t, db,
		insertUserSQL("u1", "a@example.com"),
		insertUserSQL("u2", "b@example.com"),
		"INSERT INTO beta_programs (id, name, created_at, ended_at) VALUES (1, 'Old', 1, 5)",
		"INSERT INTO beta_programs (id, name, created_at) VALUES (2, 'Live', 1)",
		"INSERT INTO beta_invite_links (program_id, token, max_claims, claim_count, created_at) VALUES (1, 'old-tok', 5, 1, 1)",
		"INSERT INTO beta_invite_links (program_id, token, max_claims, claim_count, created_at) VALUES (2, 'live-tok', 5, 0, 1)",
		"INSERT INTO beta_memberships (id, program_id, user_id, invite_link_id, credits_granted, started_at, ended_at, end_reason) VALUES (1, 1, 'u1', 1, 700, 1, 5, 'program_ended')",
	)
	if err := db.Create(&schema.CreditTransaction{UserId: "u1", Type: "GRANT_BETA", Amount: 700, BalanceAfter: 700, Note: "Old", CreatedAt: at.UnixMilli()}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Find(ledgerBefore).Error; err != nil || len(*ledgerBefore) != 1 {
		t.Fatalf("seeded ledger = %v, %v", *ledgerBefore, err)
	}
}

// openPreChange opens a fresh database, drops column from beta_programs to
// build the schema from before it existed, runs seed on it, then reopens the
// file as startup does, which runs the migration.
func openPreChange(t *testing.T, column string, seed func(db *gorm.DB)) *gorm.DB {
	t.Helper()
	// jscpd:ignore-start (sqlitextest.Open hides the file path, which this test must reopen)
	path := filepath.Join(t.TempDir(), "enx.db")
	previous := sqlitex.DB
	t.Cleanup(func() { sqlitex.DB = previous })
	db, err := sqlitex.InitWithLogLevel(path, "warn")
	if err != nil {
		t.Fatal(err)
	}
	// jscpd:ignore-end (the copy of sqlitextest.Open ends here)
	if err := db.Exec("ALTER TABLE beta_programs DROP COLUMN " + column).Error; err != nil {
		t.Fatal(err)
	}
	seed(db)
	closeDB(t, db)
	db, err = sqlitex.InitWithLogLevel(path, "warn")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeDB(t, db) })
	return db
}
