// Package sqlitefixture shares database setup between schema and startup tests.
package sqlitefixture

import (
	"database/sql"
	"os"
	"regexp"
	"testing"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

func Open(t *testing.T, path string, dsnSuffix string) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(path+dsnSuffix), &gorm.Config{Logger: gormlogger.Default.LogMode(gormlogger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB := rawDB(t, db)
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	return db
}

func Exec(t *testing.T, db *gorm.DB, stmts ...string) {
	t.Helper()
	for _, s := range stmts {
		if err := db.Exec(s).Error; err != nil {
			t.Fatalf("%s: %v", s, err)
		}
	}
}

// SQLFile reads a fixture script for execution by SQLite.
func SQLFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read SQL fixture %s: %v", path, err)
	}
	return string(data)
}

func Close(t *testing.T, db *gorm.DB) {
	t.Helper()
	_ = rawDB(t, db).Close()
}

func rawDB(t *testing.T, db *gorm.DB) *sql.DB {
	t.Helper()
	raw, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

const UncommentedAlreadyAcquaintedUserDictsDDL = `CREATE TABLE user_dicts (
		user_id TEXT NOT NULL, word_id TEXT NOT NULL,
		query_count INTEGER DEFAULT 0, already_acquainted INTEGER DEFAULT 0,
		created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
		PRIMARY KEY (user_id, word_id))`

func AssertRenamedUserDictRows(t *testing.T, db *gorm.DB) {
	t.Helper()
	var rows []struct {
		Known      bool
		QueryCount int
	}
	if err := db.Table("user_dicts").Order("word_id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || !rows[0].Known || rows[1].Known || rows[0].QueryCount != 3 {
		t.Fatalf("rows after rename: %+v", rows)
	}
	if db.Migrator().HasColumn("user_dicts", "already_acquainted") {
		t.Fatal("already_acquainted still present")
	}
}

const CommentedUserDictsDDL = `CREATE TABLE user_dicts (
    -- User identifier (UUID)
    user_id TEXT NOT NULL,
    -- Word identifier (UUID, references words.id)
    word_id TEXT NOT NULL,
    -- Query statistics
    query_count INTEGER DEFAULT 0,
    -- Familiarity flag: 0 = learning, 1 = already acquainted
    already_acquainted INTEGER DEFAULT 0,
    -- Timestamps (Unix milliseconds for P2P sync)
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    -- Composite primary key
    PRIMARY KEY (user_id, word_id)
)`

func AssertCommentedUserDictRowPreserved(t *testing.T, db *gorm.DB) {
	t.Helper()
	var ud struct {
		Known                bool
		QueryCount           int
		CreatedAt, UpdatedAt int64
	}
	if err := db.Raw(`SELECT * FROM user_dicts WHERE user_id='u1' AND word_id='w1'`).Scan(&ud).Error; err != nil {
		t.Fatal(err)
	}
	if ud.QueryCount != 3 || !ud.Known || ud.CreatedAt != 100 || ud.UpdatedAt != 200 {
		t.Fatalf("row not preserved: %+v", ud)
	}
}

const LegacyReaderDocumentsDDL = `CREATE TABLE reader_documents (
		id TEXT PRIMARY KEY,
		user_id TEXT,
		content TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL
	)`

func AssertReaderDocumentUpdatedAt(t *testing.T, db *gorm.DB, id string, want int64) {
	t.Helper()
	var updatedAt int64
	if err := db.Raw(`SELECT updated_at FROM reader_documents WHERE id = ?`, id).Scan(&updatedAt).Error; err != nil {
		t.Fatal(err)
	}
	if updatedAt != want {
		t.Fatalf("reader_documents(%s).updated_at = %d, want %d", id, updatedAt, want)
	}
}

func WordsDDL(t *testing.T, db *gorm.DB) string {
	t.Helper()
	var ddl string
	if err := db.Raw(`SELECT sql FROM sqlite_master WHERE type='table' AND name='words'`).Scan(&ddl).Error; err != nil {
		t.Fatal(err)
	}
	return ddl
}

func Count(t *testing.T, db *gorm.DB, table string) int64 {
	t.Helper()
	var n int64
	if err := db.Table(table).Count(&n).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

var EnglishNoCase = regexp.MustCompile("(?i)`?english`?[^,]*COLLATE NOCASE")

func AssertWordsNoCaseRebuild(t *testing.T, db *gorm.DB) {
	t.Helper()
	if ddl := WordsDDL(t, db); !EnglishNoCase.MatchString(ddl) {
		t.Fatalf("words not rebuilt with COLLATE NOCASE: %s", ddl)
	}
	if w, u := Count(t, db, "words"), Count(t, db, "user_dicts"); w != 0 || u != 0 {
		t.Fatalf("after NOCASE rebuild: %d words, %d user_dicts; want both cleared", w, u)
	}
}
