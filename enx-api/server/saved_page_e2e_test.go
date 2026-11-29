package server

import (
	"net/http"
	"testing"

	"enx-api/platform/clerktest"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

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

	var row sqlitex.SavedPage
	if err := db.First(&row, "id = ?", page["id"]).Error; err != nil {
		t.Fatal(err)
	}
	if row.URL != "https://example.com/article" || row.Title != "Article" {
		t.Fatalf("stored %+v", row)
	}
}
