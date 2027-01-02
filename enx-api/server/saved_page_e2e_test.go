package server

import (
	"net/http"
	"testing"

	"enx-api/platform/clerktest"
	sqlitextest "enx-api/schema/schematest"

	"github.com/golang-jwt/jwt/v5"
)

// Wiring: a page saved through the production router reaches the database.
// The saved page rules are in savedpage.
func TestE2E_SavedPageIsStored(t *testing.T) {
	jwks := clerktest.NewEnv(t)
	cfg := noTrialConfig()
	cfg.Clerk = jwks.Config()
	db := sqlitextest.Open(t)
	token := jwks.SignSessionToken(t, jwt.MapClaims{"sub": "user_e2esavedpage", "email": "saved@example.com"})
	ts, done := e2eServer(t, db, cfg)
	defer done()

	code, saved := doJSONBody(t, http.MethodPost, ts.URL+"/api/saved-pages", token,
		map[string]any{"url": "https://example.com/article?utm_source=x", "title": "Article"})
	page, _ := saved["page"].(map[string]any)
	if code != http.StatusCreated || saved["success"] != true || saved["created"] != true ||
		page["url"] != "https://example.com/article" || page["title"] != "Article" {
		t.Fatalf("save: %d %v", code, saved)
	}
	id, ok := page["id"].(string)
	if !ok || id == "" {
		t.Fatalf("save: got id %v, want a nonempty string", page["id"])
	}

	code, listed := doJSON(t, http.MethodGet, ts.URL+"/api/saved-pages", token)
	pages, _ := listed["pages"].([]any)
	if code != http.StatusOK || listed["success"] != true || len(pages) != 1 {
		t.Fatalf("list: %d %v", code, listed)
	}
	got, _ := pages[0].(map[string]any)
	if got["id"] != id || got["url"] != "https://example.com/article" || got["title"] != "Article" {
		t.Fatalf("listed %+v, want id=%s url=https://example.com/article title=Article", got, id)
	}
}
