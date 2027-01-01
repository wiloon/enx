package main

import (
	"context"
	"testing"
	"time"

	"enx-api/reader"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"
)

// ADR-022 Option A1: the cleanup job purges once as soon as it starts, so a
// restart leaves no expired Reader document on disk for up to an hour.
func TestReaderDocumentCleanupPurgesExpiredDocumentsOnStart(t *testing.T) {
	db := sqlitextest.Open(t)
	now := time.Now()
	for id, expiresAt := range map[string]time.Time{"expired": now.Add(-time.Hour), "live": now.Add(time.Hour)} {
		row := sqlitex.ReaderDocument{ID: id, UserID: "u1", Content: "text", ExpiresAt: expiresAt.UnixMilli()}
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	ids := func() (ids []string) {
		t.Helper()
		if err := db.Model(&sqlitex.ReaderDocument{}).Order("id").Pluck("id", &ids).Error; err != nil {
			t.Fatal(err)
		}
		return ids
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		runReaderDocumentCleanup(ctx, reader.NewReaderDocuments(db))
	}()
	// Joined before sqlitextest closes the database, also when the test fails.
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("the cleanup job did not stop after cancellation")
		}
	}()

	deadline := time.Now().Add(5 * time.Second)
	for len(ids()) == 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := ids(); len(got) != 1 || got[0] != "live" {
		t.Fatalf("documents left %v, want [live]", got)
	}
}
