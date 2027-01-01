package schema

import (
	"enx-api/schema/testdata/sqlitefixture"
	"path/filepath"
	"testing"
)

// TestReaderDocumentsAddsUpdatedAtColumnAndBackfillsExistingRows reproduces a
// real incident: a reader_documents table created before the updated_at
// column existed (and already holding rows) failed AutoMigrate with "Cannot
// add a NOT NULL column with default value NULL" -- SQLite refuses to add a
// NOT NULL column with no default to a non-empty table. Every /api/reader/*
// endpoint touching that column then 500'd with "no such column: updated_at"
// (see docs/architecture/adr-022-enx-ui-reader-persistence-and-retention.md
// Addendum 1). The fix is the `default:0` gorm tag on
// ReaderDocument.LastEditedAt plus the one-time backfill in Migrate.
func TestReaderDocumentsAddsUpdatedAtColumnAndBackfillsExistingRows(t *testing.T) {
	db := sqlitefixture.Open(t, filepath.Join(t.TempDir(), "test.db"), "")
	// Simulate the pre-existing production schema: reader_documents from
	// before the updated_at column existed, already holding a row.
	if err := db.Exec(sqlitefixture.LegacyReaderDocumentsDDL).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO reader_documents (id, user_id, content, created_at, expires_at) VALUES ('doc-1', 'u1', 'legacy content', 1000, 2000)`).Error; err != nil {
		t.Fatal(err)
	}

	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	sqlitefixture.AssertReaderDocumentUpdatedAt(t, db, "doc-1", 1000)
}

func TestReaderDocumentsAddsVersionToExistingRows(t *testing.T) {
	db := sqlitefixture.Open(t, filepath.Join(t.TempDir(), "version.db"), "")
	if err := db.Exec(`CREATE TABLE reader_documents (id TEXT PRIMARY KEY,user_id TEXT,content TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO reader_documents VALUES ('legacy','owner','original',1000,2000,3000)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	var row ReaderDocument
	if err := db.First(&row, "id = ?", "legacy").Error; err != nil {
		t.Fatal(err)
	}
	if row.Version != 0 || row.Content != "original" || row.LastEditedAt != 2000 || row.ExpiresAt != 3000 {
		t.Fatalf("migration changed document: %+v", row)
	}
}
