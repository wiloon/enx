package sqlitex

import (
	"enx-api/schema/testdata/sqlitefixture"
	"path/filepath"
	"testing"
)

// ADR-043: words.english matches ECDICT's stardict.word -- case-insensitive
// and unique, so a word has one row whatever its case.
func TestInitWordsEnglishIsCaseInsensitiveAndUnique(t *testing.T) {
	db := mustInitWithLogLevel(t, filepath.Join(t.TempDir(), "enx.db"))

	if !sqlitefixture.EnglishNoCase.MatchString(sqlitefixture.WordsDDL(t, db)) {
		t.Fatalf("words.english is not COLLATE NOCASE: %s", sqlitefixture.WordsDDL(t, db))
	}
	if err := db.Exec(`INSERT INTO words (id, english, created_at, updated_at) VALUES ('w1', 'Apple', 1, 1)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO words (id, english, created_at, updated_at) VALUES ('w2', 'apple', 1, 1)`).Error; err == nil {
		t.Fatal("inserted 'apple' next to 'Apple': english is not unique case-insensitively")
	}
	var id string
	db.Raw(`SELECT id FROM words WHERE english = 'APPLE'`).Scan(&id)
	if id != "w1" {
		t.Fatalf("english = 'APPLE' found %q, want w1", id)
	}
}
