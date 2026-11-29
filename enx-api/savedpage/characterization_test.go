package savedpage_test

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"enx-api/savedpage"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// handlers are the code under test, bound to one database.
type handlers struct {
	save, list, export, update, delete, deleteAll gin.HandlerFunc
}

func newHandlers(_ *gorm.DB) handlers {
	return handlers{
		save:      savedpage.SaveHandler,
		list:      savedpage.ListHandler,
		export:    savedpage.ExportHandler,
		update:    savedpage.UpdateHandler,
		delete:    savedpage.DeleteHandler,
		deleteAll: savedpage.DeleteAllHandler,
	}
}

func serve(handler gin.HandlerFunc, method, id, body string) *httptest.ResponseRecorder {
	r := gin.New()
	r.Handle(method, "/pages/:id", func(c *gin.Context) { c.Set("user_id", "owner"); c.Next() }, handler)
	req := httptest.NewRequest(method, "/pages/"+id, bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func wantFailure(t *testing.T, w *httptest.ResponseRecorder, message string) {
	t.Helper()
	want := `{"message":"` + message + `","success":false}`
	if w.Code != http.StatusInternalServerError || w.Body.String() != want {
		t.Fatalf("got %d %s, want 500 %s", w.Code, w.Body.String(), want)
	}
}

func seed(t *testing.T, db *gorm.DB) sqlitex.SavedPage {
	t.Helper()
	row := sqlitex.SavedPage{ID: "p1", UserID: "owner", URL: "https://example.com/a", Title: "a",
		Host: "example.com", CreatedAt: time.Now().UnixMilli()}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	return row
}

func exec(t *testing.T, db *gorm.DB, sql string) {
	t.Helper()
	if err := db.Exec(sql).Error; err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func TestHandlersReportAStoreFailure(t *testing.T) {
	for _, c := range []struct {
		name, method, body, message string
		handler                     func(handlers) gin.HandlerFunc
	}{
		{"save", http.MethodPost, `{"url":"https://example.com/b"}`, "could not save the page", func(h handlers) gin.HandlerFunc { return h.save }},
		{"list", http.MethodGet, "", "could not load saved pages", func(h handlers) gin.HandlerFunc { return h.list }},
		{"export", http.MethodGet, "", "could not export your saved pages", func(h handlers) gin.HandlerFunc { return h.export }},
		{"update", http.MethodPatch, `{"title":"x"}`, "could not update the page", func(h handlers) gin.HandlerFunc { return h.update }},
		{"delete", http.MethodDelete, "", "could not delete the page", func(h handlers) gin.HandlerFunc { return h.delete }},
		{"delete all", http.MethodDelete, "", "could not delete your saved pages", func(h handlers) gin.HandlerFunc { return h.deleteAll }},
	} {
		t.Run(c.name, func(t *testing.T) {
			db := sqlitextest.Open(t)
			h := newHandlers(db)
			exec(t, db, "DROP TABLE saved_pages")
			wantFailure(t, serve(c.handler(h), c.method, "p1", c.body), c.message)
		})
	}
}

func TestAFailedWriteIsReportedAndChangesNothing(t *testing.T) {
	for _, c := range []struct {
		operation, method, body, message string
		handler                          func(handlers) gin.HandlerFunc
	}{
		{"INSERT", http.MethodPost, `{"url":"https://example.com/b"}`, "could not save the page", func(h handlers) gin.HandlerFunc { return h.save }},
		{"UPDATE", http.MethodPatch, `{"title":"x"}`, "could not update the page", func(h handlers) gin.HandlerFunc { return h.update }},
	} {
		t.Run(c.operation, func(t *testing.T) {
			db := sqlitextest.Open(t)
			h := newHandlers(db)
			row := seed(t, db)
			exec(t, db, "CREATE TRIGGER fail_write BEFORE "+c.operation+
				" ON saved_pages BEGIN SELECT RAISE(ABORT, 'forced failure'); END")

			wantFailure(t, serve(c.handler(h), c.method, row.ID, c.body), c.message)

			var rows []sqlitex.SavedPage
			if err := db.Find(&rows).Error; err != nil {
				t.Fatal(err)
			}
			if len(rows) != 1 || rows[0] != row {
				t.Fatalf("rows %+v, want only %+v", rows, row)
			}
		})
	}
}
