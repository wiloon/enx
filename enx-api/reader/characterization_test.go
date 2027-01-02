package reader_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"enx-api/reader"
	"enx-api/reader/saving"
	"enx-api/repo"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const (
	pinnedID  = "9c14d6dd-9d0e-42c9-92b7-c8786a43d909"
	owner     = "owner"
	noContent = "reader: content is empty"
)

// subject is the code under test, bound to one database.
type subject struct {
	create func(ctx context.Context, userID, content string, now time.Time) (*reader.Document, error)
	list   func(ctx context.Context, userID string, now time.Time) ([]reader.DocumentSummary, error)
	update func(ctx context.Context, userID, id, content string, now time.Time) (*reader.Document, error)
	purge  func(ctx context.Context, now time.Time) (int64, error)

	createHandler, listHandler, getHandler, updateHandler, deleteHandler, saveHandler gin.HandlerFunc
}

func newSubject(db *gorm.DB) subject {
	d := reader.NewReaderDocuments(db)
	return subject{
		create: d.CreateDocument,
		list:   d.ListDocuments,
		update: d.UpdateDocument,
		purge:  d.PurgeExpired,

		createHandler: d.CreateDocumentHandler,
		listHandler:   d.ListDocumentsHandler,
		getHandler:    d.GetDocumentHandler,
		updateHandler: d.UpdateDocumentHandler,
		deleteHandler: d.DeleteDocumentHandler,
		saveHandler:   reader.NewSaveDocumentHandler(d, saving.NewSaveService(repo.ReaderDocuments{DB: db})),
	}
}

func openSubject(t *testing.T) (*gorm.DB, subject) {
	t.Helper()
	db := sqlitextest.Open(t)
	return db, newSubject(db)
}

func exec(t *testing.T, db *gorm.DB, sql string, args ...any) {
	t.Helper()
	if err := db.Exec(sql, args...).Error; err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func dropDocuments(t *testing.T, db *gorm.DB) {
	t.Helper()
	exec(t, db, "DROP TABLE reader_documents")
}

func failOn(t *testing.T, db *gorm.DB, operation string) {
	t.Helper()
	exec(t, db, "CREATE TRIGGER fail_write BEFORE "+operation+
		" ON reader_documents BEGIN SELECT RAISE(ABORT, 'forced failure'); END")
}

// trackCreates returns a function that reports how many GORM Create calls ran
// since tracking started. Used to prove eviction query errors abort before INSERT.
func trackCreates(t *testing.T, db *gorm.DB) func() int {
	t.Helper()
	n := 0
	name := "track_creates_" + t.Name()
	if err := db.Callback().Create().Before("gorm:create").Register(name, func(*gorm.DB) { n++ }); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Callback().Create().Remove(name) })
	return func() int { return n }
}

func storedRows(t *testing.T, db *gorm.DB) []sqlitex.ReaderDocument {
	t.Helper()
	var rows []sqlitex.ReaderDocument
	if err := db.Order("created_at").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	return rows
}

func fillToCap(t *testing.T, s subject) {
	t.Helper()
	start := time.Now().Add(-time.Hour)
	for i := range reader.MaxDocumentsPerUser {
		if _, err := s.create(context.Background(), owner, "doc", start.Add(time.Duration(i)*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
}

func call(handler gin.HandlerFunc, method, id, userID, body string) *httptest.ResponseRecorder {
	r := gin.New()
	r.Handle(method, "/documents/:id", func(c *gin.Context) { c.Set("user_id", userID); c.Next() }, handler)
	req := httptest.NewRequest(method, "/documents/"+id, bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func wantResponse(t *testing.T, w *httptest.ResponseRecorder, status int, body string) {
	t.Helper()
	if w.Code != status || w.Body.String() != body {
		t.Fatalf("got %d %s, want %d %s", w.Code, w.Body.String(), status, body)
	}
}

func wantFailure(t *testing.T, w *httptest.ResponseRecorder, status int, message string) {
	t.Helper()
	body, err := json.Marshal(map[string]any{"success": false, "message": message})
	if err != nil {
		t.Fatal(err)
	}
	wantResponse(t, w, status, string(body))
}

func decoded(t *testing.T, w *httptest.ResponseRecorder, status int) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", w.Body.String(), err)
	}
	if w.Code != status || body["success"] != true {
		t.Fatalf("got %d %s, want %d and success", w.Code, w.Body.String(), status)
	}
	return body
}

func TestCreateHandlerResponses(t *testing.T) {
	db, s := openSubject(t)
	post := func(body string) *httptest.ResponseRecorder {
		return call(s.createHandler, http.MethodPost, "new", owner, body)
	}

	wantFailure(t, post(`not json`), http.StatusBadRequest, "invalid request body")
	wantFailure(t, post(`{"content":""}`), http.StatusBadRequest, noContent)

	created := decoded(t, post(`{"content":"text"}`), http.StatusCreated)
	rows := storedRows(t, db)
	if len(rows) != 1 || rows[0].ID != created["id"] || rows[0].UserID != owner || rows[0].Content != "text" {
		t.Fatalf("response %v, rows %+v", created, rows)
	}

	failOn(t, db, "INSERT")
	wantFailure(t, post(`{"content":"more"}`), http.StatusBadRequest, "constraint failed: forced failure (1811)")
}

func TestListHandlerResponses(t *testing.T) {
	db, s := openSubject(t)
	get := func() *httptest.ResponseRecorder { return call(s.listHandler, http.MethodGet, "all", owner, "") }

	wantResponse(t, get(), http.StatusOK, `{"documents":[],"success":true}`)

	doc, err := s.create(context.Background(), owner, "text", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	documents := decoded(t, get(), http.StatusOK)["documents"].([]any)
	if len(documents) != 1 {
		t.Fatalf("documents %v", documents)
	}
	if got := documents[0].(map[string]any); got["id"] != doc.ID || got["preview"] != "text" || got["createdAt"] == nil || got["updatedAt"] == nil {
		t.Fatalf("summary %v", got)
	}

	dropDocuments(t, db)
	wantFailure(t, get(), http.StatusInternalServerError, "failed to list documents")
}

func TestGetHandlerResponses(t *testing.T) {
	db, s := openSubject(t)
	get := func(id string) *httptest.ResponseRecorder { return call(s.getHandler, http.MethodGet, id, owner, "") }

	doc, err := s.create(context.Background(), owner, "text", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	got := decoded(t, get(doc.ID), http.StatusOK)
	if got["id"] != doc.ID || got["content"] != "text" || got["version"] != float64(0) || got["createdAt"] == nil || got["expiresAt"] == nil {
		t.Fatalf("document %v", got)
	}
	wantFailure(t, get("missing"), http.StatusNotFound, "document not found")

	dropDocuments(t, db)
	wantFailure(t, get(doc.ID), http.StatusInternalServerError, "failed to get document")
}

func TestUpdateHandlerResponses(t *testing.T) {
	db, s := openSubject(t)
	put := func(id, body string) *httptest.ResponseRecorder {
		return call(s.updateHandler, http.MethodPut, id, owner, body)
	}

	doc, err := s.create(context.Background(), owner, "text", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	got := decoded(t, put(doc.ID, `{"content":"edited"}`), http.StatusOK)
	if got["id"] != doc.ID || got["content"] != "edited" || got["version"] != float64(0) || got["createdAt"] == nil || got["expiresAt"] == nil {
		t.Fatalf("document %v", got)
	}
	if rows := storedRows(t, db); len(rows) != 1 || rows[0].Content != "edited" {
		t.Fatalf("rows %+v", rows)
	}

	wantFailure(t, put(doc.ID, `not json`), http.StatusBadRequest, "invalid request body")
	wantFailure(t, put(doc.ID, `{"content":""}`), http.StatusBadRequest, noContent)
	wantFailure(t, put("missing", `{"content":"x"}`), http.StatusNotFound, "document not found")

	exec(t, db, "UPDATE reader_documents SET version = 1")
	wantFailure(t, put(doc.ID, `{"content":"x"}`), http.StatusConflict,
		"This document was edited elsewhere. Reopen it from My Documents before editing again.")

	dropDocuments(t, db)
	wantFailure(t, put(doc.ID, `{"content":"x"}`), http.StatusBadRequest, "SQL logic error: no such table: reader_documents (1)")
}

func TestDeleteHandlerResponses(t *testing.T) {
	db, s := openSubject(t)
	del := func(id string) *httptest.ResponseRecorder {
		return call(s.deleteHandler, http.MethodDelete, id, owner, "")
	}

	doc, err := s.create(context.Background(), owner, "text", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	wantResponse(t, del(doc.ID), http.StatusOK, `{"success":true}`)
	if rows := storedRows(t, db); len(rows) != 0 {
		t.Fatalf("rows %+v", rows)
	}

	dropDocuments(t, db)
	wantFailure(t, del(doc.ID), http.StatusInternalServerError, "failed to delete document")
}

func TestSaveHandlerResponses(t *testing.T) {
	db, s := openSubject(t)
	put := func(id, userID, body string) *httptest.ResponseRecorder {
		return call(s.saveHandler, http.MethodPut, id, userID, body)
	}

	wantResponse(t, put(pinnedID, owner, `{"content":"v1","version":1}`), http.StatusOK,
		`{"id":"`+pinnedID+`","success":true,"version":1}`)
	wantFailure(t, put(pinnedID, owner, `not json`), http.StatusBadRequest, "invalid request body")
	wantFailure(t, put(pinnedID, owner, `{"content":"x","version":0}`), http.StatusBadRequest, "invalid document UUID or version")
	wantFailure(t, put(pinnedID, owner, `{"content":"","version":2}`), http.StatusBadRequest, noContent)
	wantFailure(t, put(pinnedID, "stranger", `{"content":"x","version":2}`), http.StatusNotFound, "document not found")
	conflict := "This document was edited elsewhere. Reopen it from My Documents before editing again."
	wantFailure(t, put(pinnedID, owner, `{"content":"other","version":1}`), http.StatusConflict, conflict)
	// A body without a version takes the legacy PUT path.
	wantFailure(t, put(pinnedID, owner, `{"content":"x"}`), http.StatusConflict, conflict)

	legacy, err := s.create(context.Background(), owner, "legacy", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if got := decoded(t, put(legacy.ID, owner, `{"content":"edited"}`), http.StatusOK); got["content"] != "edited" {
		t.Fatalf("document %v", got)
	}

	dropDocuments(t, db)
	wantFailure(t, put(pinnedID, owner, `{"content":"x","version":3}`), http.StatusInternalServerError, "Failed to save document")
}

func TestStoreFailuresAreReturned(t *testing.T) {
	ctx := context.Background()
	t.Run("counting at the cap", func(t *testing.T) {
		db, s := openSubject(t)
		creates := trackCreates(t, db)
		dropDocuments(t, db)
		if doc, err := s.create(ctx, owner, "text", time.Now()); err == nil || doc != nil {
			t.Fatalf("got %v, %v", doc, err)
		}
		if n := creates(); n != 0 {
			t.Fatalf("INSERT attempted %d times; count error must abort before Create", n)
		}
	})
	t.Run("inserting", func(t *testing.T) {
		db, s := openSubject(t)
		failOn(t, db, "INSERT")
		if doc, err := s.create(ctx, owner, "text", time.Now()); err == nil || doc != nil {
			t.Fatalf("got %v, %v", doc, err)
		}
		if rows := storedRows(t, db); len(rows) != 0 {
			t.Fatalf("rows %+v", rows)
		}
	})
	t.Run("inserting at the cap", func(t *testing.T) {
		db, s := openSubject(t)
		fillToCap(t, s)
		oldestID := storedRows(t, db)[0].ID
		failOn(t, db, "INSERT")
		if doc, err := s.create(ctx, owner, "text", time.Now()); err == nil || doc != nil {
			t.Fatalf("got %v, %v", doc, err)
		}
		rows := storedRows(t, db)
		if len(rows) != reader.MaxDocumentsPerUser {
			t.Fatalf("got %d rows, want %d", len(rows), reader.MaxDocumentsPerUser)
		}
		for _, row := range rows {
			if row.ID == oldestID {
				return
			}
		}
		t.Fatalf("oldest document %s was evicted by a failed create", oldestID)
	})
	t.Run("finding the oldest", func(t *testing.T) {
		db, s := openSubject(t)
		fillToCap(t, s)
		creates := trackCreates(t, db)
		exec(t, db, "ALTER TABLE reader_documents RENAME COLUMN created_at TO renamed")
		if doc, err := s.create(ctx, owner, "text", time.Now()); err == nil || doc != nil {
			t.Fatalf("got %v, %v", doc, err)
		}
		if n := creates(); n != 0 {
			t.Fatalf("INSERT attempted %d times; oldest-row query error must abort before Create", n)
		}
	})
	t.Run("evicting the oldest", func(t *testing.T) {
		db, s := openSubject(t)
		fillToCap(t, s)
		failOn(t, db, "DELETE")
		if doc, err := s.create(ctx, owner, "text", time.Now()); err == nil || doc != nil {
			t.Fatalf("got %v, %v", doc, err)
		}
		if rows := storedRows(t, db); len(rows) != reader.MaxDocumentsPerUser {
			t.Fatalf("got %d rows", len(rows))
		}
	})
	t.Run("an oldest row without an id evicts nothing", func(t *testing.T) {
		db, s := openSubject(t)
		fillToCap(t, s)
		exec(t, db, "UPDATE reader_documents SET id = '' WHERE created_at = (SELECT min(created_at) FROM reader_documents)")
		if _, err := s.create(ctx, owner, "text", time.Now()); err != nil {
			t.Fatal(err)
		}
		if rows := storedRows(t, db); len(rows) != reader.MaxDocumentsPerUser+1 {
			t.Fatalf("got %d rows", len(rows))
		}
	})
	t.Run("listing", func(t *testing.T) {
		db, s := openSubject(t)
		dropDocuments(t, db)
		if docs, err := s.list(ctx, owner, time.Now()); err == nil || docs != nil {
			t.Fatalf("got %v, %v", docs, err)
		}
	})
	t.Run("updating", func(t *testing.T) {
		db, s := openSubject(t)
		doc, err := s.create(ctx, owner, "text", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		failOn(t, db, "UPDATE")
		if got, err := s.update(ctx, owner, doc.ID, "edited", time.Now()); err == nil || got != nil {
			t.Fatalf("got %v, %v", got, err)
		}
		if rows := storedRows(t, db); len(rows) != 1 || rows[0].Content != "text" {
			t.Fatalf("rows %+v", rows)
		}
	})
	t.Run("purging", func(t *testing.T) {
		db, s := openSubject(t)
		dropDocuments(t, db)
		if deleted, err := s.purge(ctx, time.Now()); err == nil || deleted != 0 {
			t.Fatalf("got %d, %v", deleted, err)
		}
	})
}
