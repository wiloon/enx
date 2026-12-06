//go:build integration

package middleware

import (
	"enx-api/utils/logger"
	"enx-api/utils/sqlitex"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
)

func initClerkIntegrationDB(t *testing.T) {
	t.Helper()
	logger.Init("CONSOLE", "debug", "enx-api-test")
	dbPath := filepath.Join(t.TempDir(), "enx-test.db")
	sqlitex.Init(dbPath)
	if sqlitex.DB == nil {
		t.Fatal("sqlitex.DB is nil after Init")
	}
}

// serveClerkMe sends GET /api/me with the bearer token through ClerkAuth to
// handler.
func serveClerkMe(cfg ClerkConfig, token string, handler gin.HandlerFunc) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(ClerkAuth(cfg, testSignIn(), nil))
	r.GET("/api/me", handler)
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestClerkAuth_ValidTokenProvisionsUser(t *testing.T) {
	initClerkIntegrationDB(t)
	env, cfg := testClerkEnv(t)

	sub := "user_integrationclerk001"
	t.Cleanup(func() {
		sqlitex.DB.Exec("DELETE FROM users WHERE auth_subject = ?", sub)
	})
	sqlitex.DB.Exec("DELETE FROM users WHERE auth_subject = ?", sub)

	token := env.SignSessionToken(t, jwt.MapClaims{
		"sub":   sub,
		"email": "clerk-mw@example.com",
		"name":  "Clerk MW",
	})

	w := serveClerkMe(cfg, token, func(c *gin.Context) {
		if got, _ := c.Get("auth_subject"); got != sub {
			t.Fatalf("auth_subject = %v, want %s", got, sub)
		}
		if _, ok := c.Get("user_id"); !ok {
			t.Fatal("expected user_id in context")
		}
		c.Status(http.StatusOK)
	})

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200, body: %s", w.Code, w.Body.String())
	}
}

// A token a few seconds past exp by our clock must still be accepted:
// clerk-js's ~60s-TTL refresh timer is frozen while the extension's MV3
// service worker is suspended, and homelab pods have loose clock sync.
// clerkClockLeeway (60s) covers that.
func TestClerkAuth_ExpiredWithinLeewayAccepted(t *testing.T) {
	initClerkIntegrationDB(t)
	env, cfg := testClerkEnv(t)

	sub := "user_integrationclerk_leeway"
	t.Cleanup(func() {
		sqlitex.DB.Exec("DELETE FROM users WHERE auth_subject = ?", sub)
	})
	sqlitex.DB.Exec("DELETE FROM users WHERE auth_subject = ?", sub)

	now := time.Now()
	token := env.SignSessionToken(t, jwt.MapClaims{
		"sub":   sub,
		"email": "clerk-leeway@example.com",
		"iat":   now.Add(-90 * time.Second).Unix(),
		"exp":   now.Add(-30 * time.Second).Unix(),
	})

	w := serveClerkMe(cfg, token, func(c *gin.Context) { c.Status(http.StatusOK) })

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (token 30s past exp is within leeway), body: %s", w.Code, w.Body.String())
	}
}
