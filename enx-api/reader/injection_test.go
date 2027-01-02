package reader_test

import (
	"context"
	"testing"
	"time"

	"enx-api/reader"
	sqlitextest "enx-api/schema/schematest"
)

func TestReaderDocumentsWriteToTheInjectedDatabase(t *testing.T) {
	injected := sqlitextest.Open(t)
	other := sqlitextest.Open(t) // the legacy global now points here

	doc, err := reader.NewReaderDocuments(injected).CreateDocument(context.Background(), owner, "text", time.Now())
	if err != nil {
		t.Fatal(err)
	}

	if rows := storedRows(t, injected); len(rows) != 1 || rows[0].ID != doc.ID {
		t.Errorf("injected database rows %+v, want document %s", rows, doc.ID)
	}
	if rows := storedRows(t, other); len(rows) != 0 {
		t.Errorf("other database rows %+v, want none", rows)
	}
}
