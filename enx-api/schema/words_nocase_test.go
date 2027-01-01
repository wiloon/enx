package schema

import (
	"enx-api/schema/testdata/sqlitefixture"
	"path/filepath"
	"testing"
)

// A database from before ADR-043 (case-sensitive english) is migrated by
// clearing words and the table that references it, then rebuilding words.
// Other tables are untouched, and a second start changes nothing.
func TestMigrateCaseSensitiveWords(t *testing.T) {
	path := filepath.Join(t.TempDir(), "enx.db")
	db := sqlitefixture.Open(t, path, "")
	for _, stmt := range []string{
		`CREATE TABLE words (id TEXT PRIMARY KEY, english TEXT NOT NULL UNIQUE, chinese TEXT, pronunciation TEXT,
			created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER, load_count INTEGER NOT NULL DEFAULT 0)`,
		`CREATE INDEX idx_words_english_lower ON words(LOWER(english))`,
		`INSERT INTO words (id, english, created_at, updated_at) VALUES ('w1', 'US', 1, 1), ('w2', 'us', 1, 1)`,
		`CREATE TABLE user_dicts (user_id TEXT NOT NULL, word_id TEXT NOT NULL, query_count INTEGER DEFAULT 0,
			already_acquainted INTEGER DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, word_id))`,
		`INSERT INTO user_dicts (user_id, word_id, created_at, updated_at) VALUES ('u1', 'w1', 1, 1)`,
		`CREATE TABLE users (id TEXT PRIMARY KEY, clerk_user_id TEXT, name TEXT, email TEXT, password TEXT, status TEXT)`,
		`INSERT INTO users (id, email) VALUES ('u1', 'a@example.com')`,
	} {
		if err := db.Exec(stmt).Error; err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}

	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}

	if !sqlitefixture.EnglishNoCase.MatchString(sqlitefixture.WordsDDL(t, db)) {
		t.Fatalf("words not rebuilt with COLLATE NOCASE: %s", sqlitefixture.WordsDDL(t, db))
	}
	if w, u := sqlitefixture.Count(t, db, "words"), sqlitefixture.Count(t, db, "user_dicts"); w != 0 || u != 0 {
		t.Fatalf("after migration: %d words, %d user_dicts; want both cleared", w, u)
	}
	if n := sqlitefixture.Count(t, db, "users"); n != 1 {
		t.Fatalf("users: %d rows, want the 1 untouched", n)
	}
	var lowerIdx int64
	db.Raw(`SELECT count(*) FROM sqlite_master WHERE name = 'idx_words_english_lower'`).Scan(&lowerIdx)
	if lowerIdx != 0 {
		t.Fatal("idx_words_english_lower survived; it is redundant with a NOCASE column")
	}

	// Idempotent: data written after the migration survives the next start.
	if err := db.Exec(`INSERT INTO words (id, english, created_at, updated_at) VALUES ('w3', 'run', 1, 1)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	if n := sqlitefixture.Count(t, db, "words"); n != 1 {
		t.Fatalf("second start: %d words, want the row written after the migration", n)
	}
}
