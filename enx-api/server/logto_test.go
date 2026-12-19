package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/utils/sqlitex/sqlitextest"

	"github.com/golang-jwt/jwt/v5"
)

func logtoConfig(cfg *config.Config, issuer *clerktest.ES384Issuer) {
	cfg.AuthProvider = "logto"
	cfg.OIDC.Issuer = clerktest.ES384IssuerURL
	cfg.OIDC.JWKSURL = issuer.JWKSURL
	cfg.OIDC.Audience = "https://api.example"
	cfg.OIDC.AllowedSigningAlgorithms = []string{"ES384"}
	cfg.OIDC.AuthorizedParties = []string{"app-id"}
	cfg.OIDC.AuthorizedPartyClaim = "client_id"
	cfg.Clerk.SecretKey = "sk_test_unused"
}

func TestLogtoProvisioning(t *testing.T) {
	issuer := clerktest.NewES384Issuer(t)
	cfg := config.Default()
	logtoConfig(cfg, issuer)
	cfg.OIDC.NameClaim = "nickname"
	db := sqlitextest.Open(t)
	ts := httptest.NewServer(setupRouterWithStripe(db, cfg, metrics.New(), nil))
	defer ts.Close()
	for _, tc := range []struct{ sub, nickname, name string }{
		{"longsubject", "", "user-longsubj"},
		{"short", "", "user-short"},
		{"named", "Pat", "Pat"},
	} {
		token := issuer.Sign(t, jwt.MapClaims{"sub": tc.sub, "nickname": tc.nickname, "aud": cfg.OIDC.Audience, "client_id": "app-id"})
		code, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", token)
		if code != http.StatusOK || body["name"] != tc.name || body["email"] != "" || body["id"] == "" {
			t.Fatalf("first sign-in: %d %+v", code, body)
		}
		code, again := doJSON(t, http.MethodGet, ts.URL+"/api/me", token)
		if code != http.StatusOK || again["id"] != body["id"] {
			t.Fatalf("repeat: %d %+v", code, again)
		}
	}
}

func TestLogtoRejectsMissingParty(t *testing.T) {
	issuer := clerktest.NewES384Issuer(t)
	cfg := config.Default()
	logtoConfig(cfg, issuer)
	ts := httptest.NewServer(setupRouterWithStripe(sqlitextest.Open(t), cfg, metrics.New(), nil))
	defer ts.Close()
	token := issuer.Sign(t, jwt.MapClaims{"sub": "missing-party", "aud": cfg.OIDC.Audience, "email": "test@example.com"})
	if code, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", token); code != http.StatusUnauthorized {
		t.Fatalf("missing party: %d %+v", code, body)
	}
}

func assertLogtoLifecycleUnavailable(t *testing.T, base string, issuer *clerktest.ES384Issuer) {
	t.Helper()
	token := issuer.Sign(t, jwt.MapClaims{"sub": "lifecycle-user", "aud": "https://api.example", "client_id": "app-id", "email": "lifecycle@example.com"})
	code, body := doJSON(t, http.MethodGet, base+"/api/me", token)
	if code != http.StatusOK {
		t.Fatalf("sign-in: %d %+v", code, body)
	}
	// An invalid confirmation cannot reach an external backend even if it is selected.
	code, result := doJSONBody(t, http.MethodDelete, base+"/api/me", token, map[string]string{"confirmation": "wrong"})
	if code != http.StatusServiceUnavailable || result["code"] != "not_configured" {
		t.Fatalf("delete: %d %+v", code, result)
	}
	code, after := doJSON(t, http.MethodGet, base+"/api/me", token)
	if code != http.StatusOK || after["id"] != body["id"] || after["status"] != "active" {
		t.Fatalf("after delete: %d %+v", code, after)
	}
}

func TestLogtoLifecycleUnavailable(t *testing.T) {
	issuer := clerktest.NewES384Issuer(t)
	cfg := config.Default()
	logtoConfig(cfg, issuer)
	ts := httptest.NewServer(setupRouterWithStripe(sqlitextest.Open(t), cfg, metrics.New(), nil))
	defer ts.Close()
	assertLogtoLifecycleUnavailable(t, ts.URL, issuer)
}
