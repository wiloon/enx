package sqlitex

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	zapLog "enx-api/utils/logger"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func closeDB(t *testing.T, db *gorm.DB) {
	t.Helper()
	if db == nil {
		return
	}
	raw, err := db.DB()
	if err != nil {
		t.Errorf("get underlying database: %v", err)
		return
	}
	if err := raw.Close(); err != nil {
		t.Errorf("close database: %v", err)
	}
}

// runInitWithLogLevel calls InitWithLogLevel while preserving the previous
// global DB and ensuring any handle opened by startup is closed on cleanup,
// even when startup fails after opening the file.
func runInitWithLogLevel(t *testing.T, path, level string) (*gorm.DB, error) {
	t.Helper()
	previous := DB
	t.Cleanup(func() { DB = previous })
	got, err := InitWithLogLevel(path, level)
	opened := DB
	if opened != nil && opened != previous {
		t.Cleanup(func() { closeDB(t, opened) })
	}
	return got, err
}

func captureStartupLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	restore := zapLog.Swap(zapLog.NewConsole(&buf))
	t.Cleanup(restore)
	return &buf
}

func querySchemaMigrationVersions(t *testing.T, db *gorm.DB) []string {
	t.Helper()
	var versions []string
	if err := db.Raw("SELECT version FROM schema_migrations ORDER BY rowid").Scan(&versions).Error; err != nil {
		t.Fatal(err)
	}
	return versions
}

func TestInitWithLogLevel_ReopensHistoricalTablesOnBillingCompatibleDB(t *testing.T) {
	t.Run("repairs renames drops and backfills", func(t *testing.T) {
		path := initializedDatabase(t)
		ensurePre1027UsersSubject(t, path)
		execOnFile(t, path,
			`CREATE UNIQUE INDEX idx_users_email ON users(email)`,
			`INSERT INTO users (id, clerk_user_id, name, email, status) VALUES ('u1', 'sub_alice', 'Alice', 'shared@example.com', '')`,
			`DROP TABLE user_dicts`,
			commentedUserDictsDDL,
			`INSERT INTO user_dicts (user_id, word_id, query_count, already_acquainted, created_at, updated_at) VALUES ('u1', 'w1', 3, 1, 100, 200)`,
			`DROP TABLE reader_documents`,
			legacyReaderDocumentsDDL,
			`INSERT INTO reader_documents (id, user_id, content, created_at, expires_at) VALUES ('doc-1', 'u1', 'legacy content', 1000, 2000)`,
			`INSERT INTO words (id, english, pronunciation, created_at, updated_at) VALUES ('w1', 'universally', 'ju:ni''v\\:sәli', 1, 1)`,
			`CREATE TABLE dictionary_lookup_quota (user_id TEXT, date TEXT, count INTEGER)`,
			`CREATE TABLE page_reports (id TEXT PRIMARY KEY, user_id TEXT, url TEXT)`,
		)

		db, err := runInitWithLogLevel(t, path, "error")
		if err != nil {
			t.Fatalf("InitWithLogLevel: %v", err)
		}
		if db == nil || db != DB {
			t.Fatalf("InitWithLogLevel handle = %p, global DB = %p", db, DB)
		}

		// Pre-AutoMigrate users rebuild & auth_subject rename + post-AutoMigrate status backfill.
		if db.Migrator().HasColumn("users", "clerk_user_id") || !db.Migrator().HasColumn("users", "auth_subject") {
			t.Fatal("users subject column was not migrated to auth_subject")
		}
		if indexes := subjectIndexNames(t, db); !reflect.DeepEqual(indexes, []string{"idx_users_auth_subject"}) {
			t.Fatalf("subject indexes = %v, want [idx_users_auth_subject]", indexes)
		}
		if db.Migrator().HasIndex("users", "idx_users_email") {
			t.Fatal("idx_users_email survived profile uniqueness rebuild")
		}
		if err := db.Exec(`INSERT INTO users (id, auth_subject, name, email, status) VALUES ('u2', 'sub_bob', 'Bob', 'shared@example.com', 'active')`).Error; err != nil {
			t.Fatalf("duplicate email rejected after profile uniqueness rebuild: %v", err)
		}
		var u struct {
			AuthSubject string
			Status      string
		}
		if err := db.Raw(`SELECT auth_subject, status FROM users WHERE id = 'u1'`).Scan(&u).Error; err != nil {
			t.Fatal(err)
		}
		if u.AuthSubject != "sub_alice" || u.Status != "active" {
			t.Fatalf("u1 = %+v, want auth_subject=sub_alice status=active", u)
		}

		// Pre-AutoMigrate user_dicts commented DDL repair + already_acquainted -> known.
		var udDDL string
		if err := db.Raw(`SELECT sql FROM sqlite_master WHERE type='table' AND name='user_dicts'`).Scan(&udDDL).Error; err != nil {
			t.Fatal(err)
		}
		if strings.Contains(udDDL, "--") {
			t.Fatalf("user_dicts DDL still has comments: %s", udDDL)
		}
		if db.Migrator().HasColumn("user_dicts", "already_acquainted") || !db.Migrator().HasColumn("user_dicts", "known") {
			t.Fatal("user_dicts column was not migrated to known")
		}
		var ud UserDict
		if err := db.Raw(`SELECT * FROM user_dicts WHERE user_id = 'u1' AND word_id = 'w1'`).Scan(&ud).Error; err != nil {
			t.Fatal(err)
		}
		if ud.QueryCount != 3 || !ud.Known || ud.CreatedAt != 100 || ud.UpdatedAt != 200 {
			t.Fatalf("user_dicts row not preserved: %+v", ud)
		}

		// AutoMigrate adds reader_documents.updated_at (default:0) and startup backfills it to created_at.
		var updatedAt int64
		if err := db.Raw(`SELECT updated_at FROM reader_documents WHERE id = 'doc-1'`).Scan(&updatedAt).Error; err != nil {
			t.Fatal(err)
		}
		if updatedAt != 1000 {
			t.Fatalf("reader_documents.updated_at = %d, want 1000 (created_at)", updatedAt)
		}

		// Post-AutoMigrate drops and ECDICT phonetic repair.
		for _, dropped := range []string{"dictionary_lookup_quota", "page_reports"} {
			if db.Migrator().HasTable(dropped) {
				t.Errorf("legacy table %s still exists after startup", dropped)
			}
		}
		var pron string
		if err := db.Raw(`SELECT pronunciation FROM words WHERE id = 'w1'`).Scan(&pron).Error; err != nil {
			t.Fatal(err)
		}
		if pron != "ju:ni'vә:sәli" {
			t.Fatalf("words.pronunciation = %q, want %q", pron, "ju:ni'vә:sәli")
		}
	})

	t.Run("renames uncommented already_acquainted column", func(t *testing.T) {
		path := initializedDatabase(t)
		execOnFile(t, path,
			`DROP TABLE user_dicts`,
			uncommentedAlreadyAcquaintedUserDictsDDL,
			`INSERT INTO user_dicts VALUES ('u1','w1',3,1,100,200), ('u1','w2',1,0,100,200)`,
		)

		db, err := runInitWithLogLevel(t, path, "error")
		if err != nil {
			t.Fatalf("InitWithLogLevel: %v", err)
		}
		if db.Migrator().HasColumn("user_dicts", "already_acquainted") || !db.Migrator().HasColumn("user_dicts", "known") {
			t.Fatal("user_dicts.already_acquainted was not renamed to known")
		}
		var rows []UserDict
		if err := db.Order("word_id").Find(&rows).Error; err != nil {
			t.Fatal(err)
		}
		if len(rows) != 2 || !rows[0].Known || rows[1].Known || rows[0].QueryCount != 3 {
			t.Fatalf("user_dicts rows after rename = %+v", rows)
		}
	})

	t.Run("rebuilds case-sensitive words table", func(t *testing.T) {
		path := initializedDatabase(t)
		execOnFile(t, path,
			`DROP TABLE words`,
			`CREATE TABLE words (id TEXT PRIMARY KEY, english TEXT NOT NULL UNIQUE, chinese TEXT, pronunciation TEXT,
				created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER, load_count INTEGER NOT NULL DEFAULT 0)`,
			`CREATE INDEX idx_words_english_lower ON words(LOWER(english))`,
			`INSERT INTO words (id, english, created_at, updated_at) VALUES ('w1', 'US', 1, 1), ('w2', 'us', 1, 1)`,
			`INSERT INTO user_dicts (user_id, word_id, created_at, updated_at) VALUES ('u1', 'w1', 1, 1)`,
			`INSERT INTO users (id, auth_subject, email, status) VALUES ('u1', 'sub_keep', 'keep@example.com', 'active')`,
		)

		db, err := runInitWithLogLevel(t, path, "error")
		if err != nil {
			t.Fatalf("InitWithLogLevel: %v", err)
		}
		if !englishNoCase.MatchString(wordsDDL(t)) {
			t.Fatalf("words not rebuilt with COLLATE NOCASE: %s", wordsDDL(t))
		}
		if w, u := count(t, "words"), count(t, "user_dicts"); w != 0 || u != 0 {
			t.Fatalf("after NOCASE rebuild: %d words, %d user_dicts; want both cleared", w, u)
		}
		var sub string
		if err := db.Raw(`SELECT auth_subject FROM users WHERE id = 'u1'`).Scan(&sub).Error; err != nil {
			t.Fatal(err)
		}
		if sub != "sub_keep" {
			t.Fatalf("users.auth_subject = %q, want sub_keep", sub)
		}
	})
}

func TestInitWithLogLevel_PreCutoverRefusalPreservesHandleBytesAndLogs(t *testing.T) {
	// Positive baseline: successful startup at info level emits "opening db:".
	freshPath := filepath.Join(t.TempDir(), "fresh.db")
	okLogs := captureStartupLogs(t)
	if _, err := runInitWithLogLevel(t, freshPath, "info"); err != nil {
		t.Fatalf("fresh InitWithLogLevel: %v", err)
	}
	if !strings.Contains(okLogs.String(), "opening db:") {
		t.Fatalf("successful startup logs missing %q: %s", "opening db:", okLogs.String())
	}

	// Refusal: pre-cutover billing schema fails before opening the file for writes.
	legacyPath := filepath.Join(t.TempDir(), "legacy.db")
	execOnFile(t, legacyPath, append(legacyStatements(t, "schema.sql"), legacyStatements(t, "subscribed.sql")...)...)
	before, err := os.ReadFile(legacyPath)
	if err != nil {
		t.Fatal(err)
	}

	original := DB
	sentinel := &gorm.DB{}
	DB = sentinel
	t.Cleanup(func() { DB = original })

	refuseLogs := captureStartupLogs(t)
	got, err := InitWithLogLevel(legacyPath, "info")
	if err == nil || !strings.Contains(err.Error(), "unsupported billing schema") {
		t.Fatalf("InitWithLogLevel = %v, want unsupported billing schema", err)
	}
	if got != nil {
		t.Fatalf("InitWithLogLevel returned handle %p on refusal, want nil", got)
	}
	if DB != sentinel {
		t.Fatalf("global DB = %p after refusal, want preserved sentinel %p", DB, sentinel)
	}
	if strings.Contains(refuseLogs.String(), "opening db:") {
		t.Fatalf("refused startup logged %q: %s", "opening db:", refuseLogs.String())
	}
	after, err := os.ReadFile(legacyPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("refused pre-cutover database file bytes changed")
	}
}

func TestInitWithLogLevel_FreshStartupPersistsBillingVersionsInLiteralOrderAndReopens(t *testing.T) {
	want := []string{
		"297-webhook-receipts-v1",
		"297-subscription-ownership-v1",
		"297-credit-provenance-v1",
		"297-deletion-gates-v1",
		"532-deletion-attempts-v1",
	}

	path := filepath.Join(t.TempDir(), "fresh-billing.db")
	previous := DB
	t.Cleanup(func() { DB = previous })

	first, err := InitWithLogLevel(path, "error")
	if err != nil {
		t.Fatalf("fresh InitWithLogLevel: %v", err)
	}
	if first == nil {
		t.Fatal("fresh InitWithLogLevel returned nil handle")
	}
	gotFirst := querySchemaMigrationVersions(t, first)
	if !reflect.DeepEqual(gotFirst, want) {
		closeDB(t, first)
		t.Fatalf("fresh schema_migrations = %v, want %v", gotFirst, want)
	}
	closeDB(t, first)

	second, err := InitWithLogLevel(path, "error")
	if err != nil {
		t.Fatalf("reopen InitWithLogLevel: %v", err)
	}
	t.Cleanup(func() { closeDB(t, second) })
	gotSecond := querySchemaMigrationVersions(t, second)
	if !reflect.DeepEqual(gotSecond, want) {
		t.Fatalf("reopen schema_migrations = %v, want %v", gotSecond, want)
	}
}

func TestInitWithLogLevel_AutoMigrateFailureAbortsBeforeSubsequentWrites(t *testing.T) {
	path := initializedDatabase(t)
	execOnFile(t, path,
		`DROP TABLE feedback`,
		`CREATE VIEW feedback AS SELECT 1 AS id`,
		`CREATE TABLE dictionary_lookup_quota (user_id TEXT, date TEXT, count INTEGER)`,
		`CREATE TABLE page_reports (id TEXT PRIMARY KEY, user_id TEXT, url TEXT)`,
		`INSERT INTO users (id, auth_subject, status) VALUES ('u1', 'sub_u1', '')`,
		`INSERT INTO reader_documents (id, user_id, content, created_at, updated_at, expires_at) VALUES ('doc-1', 'u1', 'body', 1000, 0, 2000)`,
		`INSERT INTO words (id, english, pronunciation, created_at, updated_at) VALUES ('w1', 'universally', 'ju:ni''v\\:sәli', 1, 1)`,
	)

	previous := DB
	t.Cleanup(func() { DB = previous })
	got, err := InitWithLogLevel(path, "error")
	opened := DB
	if opened != nil && opened != previous {
		closeDB(t, opened)
	}
	if err == nil || !strings.Contains(err.Error(), "auto-migrate database") {
		t.Fatalf("InitWithLogLevel = %v, want auto-migrate database error", err)
	}
	if got != nil {
		t.Fatalf("InitWithLogLevel returned handle %p on AutoMigrate failure, want nil", got)
	}

	inspect, err := gorm.Open(sqlite.Open(path), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeDB(t, inspect) })

	for _, table := range []string{"dictionary_lookup_quota", "page_reports"} {
		if !inspect.Migrator().HasTable(table) {
			t.Errorf("post-AutoMigrate drop ran for %s despite AutoMigrate failure", table)
		}
	}
	var status string
	if err := inspect.Raw(`SELECT status FROM users WHERE id = 'u1'`).Scan(&status).Error; err != nil {
		t.Fatal(err)
	}
	if status != "" {
		t.Errorf("users.status = %q, want empty (backfill must not run)", status)
	}
	var updatedAt int64
	if err := inspect.Raw(`SELECT updated_at FROM reader_documents WHERE id = 'doc-1'`).Scan(&updatedAt).Error; err != nil {
		t.Fatal(err)
	}
	if updatedAt != 0 {
		t.Errorf("reader_documents.updated_at = %d, want 0 (backfill must not run)", updatedAt)
	}
	var pron string
	if err := inspect.Raw(`SELECT pronunciation FROM words WHERE id = 'w1'`).Scan(&pron).Error; err != nil {
		t.Fatal(err)
	}
	if pron != `ju:ni'v\\:sәli` {
		t.Errorf("words.pronunciation = %q, want original uncleaned value", pron)
	}
}

func TestInitWithLogLevel_PostMigrationWriteFailureLogsAndContinuesToReaderBackfill(t *testing.T) {
	path := initializedDatabase(t)
	execOnFile(t, path,
		`INSERT INTO users (id, auth_subject, status) VALUES ('u1', 'sub_u1', '')`,
		`INSERT INTO reader_documents (id, user_id, content, created_at, updated_at, expires_at) VALUES ('doc-1', 'u1', 'body', 1000, 0, 2000)`,
		`CREATE TRIGGER reject_user_status_update
		 BEFORE UPDATE OF status ON users
		 WHEN NEW.status = 'active'
		 BEGIN
		     SELECT RAISE(ABORT, 'reject user status update');
		 END`,
	)

	logs := captureStartupLogs(t)
	db, err := runInitWithLogLevel(t, path, "info")
	if err != nil {
		t.Fatalf("InitWithLogLevel = %v, want startup to succeed after logged post-migration write failure", err)
	}
	if db == nil {
		t.Fatal("InitWithLogLevel returned nil handle")
	}
	if out := logs.String(); !strings.Contains(out, "failed to migrate existing user status:") || !strings.Contains(out, "reject user status update") {
		t.Fatalf("logs missing user-status failure details: %s", out)
	}

	var status string
	if err := db.Raw(`SELECT status FROM users WHERE id = 'u1'`).Scan(&status).Error; err != nil {
		t.Fatal(err)
	}
	if status != "" {
		t.Fatalf("users.status = %q, want empty after rejected update", status)
	}
	var updatedAt int64
	if err := db.Raw(`SELECT updated_at FROM reader_documents WHERE id = 'doc-1'`).Scan(&updatedAt).Error; err != nil {
		t.Fatal(err)
	}
	if updatedAt != 1000 {
		t.Fatalf("reader_documents.updated_at = %d, want 1000 (later backfill must persist)", updatedAt)
	}
}
