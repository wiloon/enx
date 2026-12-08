package httpapi_test

import (
	"database/sql"
	"path/filepath"
	"testing"

	"enx-api/utils/sqlitex"
)

// A database from before programs had join credits migrates at startup: the
// ended program still reports program_ended, an active program grants
// nothing until the owner replaces it, and history is untouched.
func TestPreChangeDatabaseMigratesAndKeepsHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "enx.db")
	previous := sqlitex.DB
	t.Cleanup(func() { sqlitex.DB = previous })

	// Build the pre-change schema: the current one without the new column.
	db, err := sqlitex.InitWithLogLevel(path, "warn")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("ALTER TABLE beta_programs DROP COLUMN join_credits").Error; err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		"INSERT INTO users (id, auth_subject, email, status, created_at) VALUES ('u1', 'sub_u1', 'a@example.com', 'active', 1)",
		"INSERT INTO users (id, auth_subject, email, status, created_at) VALUES ('u2', 'sub_u2', 'b@example.com', 'active', 1)",
		"INSERT INTO beta_programs (id, name, created_at, ended_at) VALUES (1, 'Old', 1, 5)",
		"INSERT INTO beta_programs (id, name, created_at) VALUES (2, 'Live', 1)",
		"INSERT INTO beta_invite_links (program_id, token, max_claims, claim_count, created_at) VALUES (1, 'old-tok', 5, 1, 1)",
		"INSERT INTO beta_invite_links (program_id, token, max_claims, claim_count, created_at) VALUES (2, 'live-tok', 5, 0, 1)",
		"INSERT INTO beta_memberships (id, program_id, user_id, invite_link_id, credits_granted, started_at, ended_at, end_reason) VALUES (1, 1, 'u1', 1, 700, 1, 5, 'program_ended')",
	} {
		if err := db.Exec(q).Error; err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if err := db.Create(&sqlitex.CreditTransaction{UserId: "u1", Type: "GRANT_BETA", Amount: 700, BalanceAfter: 700, Note: "Old", CreatedAt: at.UnixMilli()}).Error; err != nil {
		t.Fatal(err)
	}
	closeDB(t, db)

	// Startup: reopen, which runs AutoMigrate.
	db, err = sqlitex.InitWithLogLevel(path, "warn")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeDB(t, db) })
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
	db.Raw("SELECT credits_granted FROM beta_memberships WHERE id = 1").Scan(&granted)
	db.Raw("SELECT COUNT(*) FROM beta_memberships").Scan(&members)
	db.Raw("SELECT COUNT(*) FROM credit_accounts WHERE user_id = 'u2'").Scan(&accounts)
	var ledger []sqlitex.CreditTransaction
	db.Find(&ledger)
	if granted != 700 || len(ledger) != 1 || ledger[0].Amount != 700 || members != 1 || accounts != 0 {
		t.Errorf("history changed: credits_granted %d, ledger %v, memberships %d, u2 accounts %d", granted, ledger, members, accounts)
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
