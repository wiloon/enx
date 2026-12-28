package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	accountadapters "enx-api/account/adapters"
	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	"github.com/golang-jwt/jwt/v5"
)

func TestLogtoTrialIdentityProvisioning(t *testing.T) {
	cfg := config.Default()
	issuer := clerktest.NewES384Issuer(t)
	logtoConfig(cfg, issuer)
	db := sqlitextest.Open(t)
	ts := httptest.NewServer(setupRouterWithStripe(db, cfg, metrics.New(), nil))
	defer ts.Close()
	const unionID = "oWeChat_Unit-Test123"
	const digest = "5cd9801f47f1ebacff1f1aeb099068c303841832411c115a9206514a68adb533"
	for _, tc := range []struct {
		name      string
		claims    []any
		wantTrial float64
	}{
		{"first", []any{unionID, unionID}, 100},
		{"absent", []any{nil}, 0},
		{"numeric", []any{42}, 0},
		{"blank", []any{" "}, 0},
		{"email", []any{"pat@example.com"}, 0},
		{"malformed", []any{"bad value"}, 0},
		{"late", []any{nil, unionID}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var id string
			for _, claim := range tc.claims {
				token := signLogtoTrialToken(t, issuer, tc.name, claim)
				status, me := doJSON(t, http.MethodGet, ts.URL+"/api/me", token)
				if status != http.StatusOK || me["id"] == "" || (id != "" && me["id"] != id) {
					t.Fatalf("sign-in: %d %v", status, me)
				}
				id = me["id"].(string)
				got, err := accountadapters.NewUsers(db).WeChatTrialIdentityHMAC(context.Background(), id)
				if err != nil || (claim == unionID && (got == nil || *got != digest)) || (claim != unionID && got != nil) {
					t.Fatalf("stored association for claim %v = %v, %v", claim, got, err)
				}
				status, billing := doJSON(t, http.MethodGet, ts.URL+"/api/billing/me", token)
				if status != http.StatusOK || billing["credits"].(map[string]any)["trialBalance"] != tc.wantTrial {
					t.Fatalf("billing: %d %v, want trial %v", status, billing, tc.wantTrial)
				}
			}
			if tc.name == "absent" {
				if err := db.Create(&sqlitex.CreditAccount{UserId: id, TopupBalance: 25}).Error; err != nil {
					t.Fatal(err)
				}
				token := signLogtoTrialToken(t, issuer, tc.name, nil)
				status, billing := doJSON(t, http.MethodGet, ts.URL+"/api/billing/me", token)
				if status != http.StatusOK || billing["credits"].(map[string]any)["topupBalance"] != float64(25) {
					t.Fatalf("purchased credits: %d %v", status, billing)
				}
			}
		})
	}
}

func TestLogtoDevelopmentEmailTrial(t *testing.T) {
	cfg := config.Default()
	issuer := clerktest.NewES384Issuer(t)
	logtoConfig(cfg, issuer)
	cfg.Enx.DevMode = true
	cfg.Account.TrialIdentityMode = "development-email"
	ts := httptest.NewServer(setupRouterWithStripe(sqlitextest.Open(t), cfg, metrics.New(), nil))
	defer ts.Close()
	token := signLogtoTrialToken(t, issuer, "homelab", nil)
	status, billing := doJSON(t, http.MethodGet, ts.URL+"/api/billing/me", token)
	if status != http.StatusOK || billing["credits"].(map[string]any)["trialBalance"] != float64(100) {
		t.Fatalf("HomeLab email trial: %d %v", status, billing)
	}
}

func signLogtoTrialToken(t *testing.T, issuer *clerktest.ES384Issuer, sub string, unionID any) string {
	t.Helper()
	claims := jwt.MapClaims{"sub": sub, "aud": "https://api.example", "client_id": "app-id", "email": sub + "@example.com"}
	if unionID != nil {
		claims["wechat_unionid"] = unionID
	}
	return issuer.Sign(t, claims)
}

func logtoConfig(cfg *config.Config, issuer *clerktest.ES384Issuer) {
	cfg.AuthProvider = "logto"
	cfg.Account.EmailHMACKey = "test-hmac"
	cfg.OIDC.Issuer = clerktest.ES384IssuerURL
	cfg.OIDC.JWKSURL = issuer.JWKSURL
	cfg.OIDC.Audience = "https://api.example"
	cfg.OIDC.AllowedSigningAlgorithms = []string{"ES384"}
	cfg.OIDC.AuthorizedParties = []string{"app-id"}
	cfg.OIDC.AuthorizedPartyClaim = "client_id"
	cfg.Clerk.SecretKey = "sk_test_unused"
	cfg.Admin.AuthSubjects = []string{adminSub}
}

func newLogtoTestServer(t *testing.T, nameClaim string) (*httptest.Server, *clerktest.ES384Issuer) {
	t.Helper()
	issuer := clerktest.NewES384Issuer(t)
	cfg := config.Default()
	logtoConfig(cfg, issuer)
	cfg.OIDC.NameClaim = nameClaim
	ts := httptest.NewServer(setupRouterWithStripe(sqlitextest.Open(t), cfg, metrics.New(), nil))
	t.Cleanup(ts.Close)
	return ts, issuer
}

func TestLogtoProvisioning(t *testing.T) {
	ts, issuer := newLogtoTestServer(t, "nickname")
	for _, tc := range []struct{ sub, nickname, name string }{
		{"longsubject", "", "user-longsubj"},
		{"short", "", "user-short"},
		{"named", "Pat", "Pat"},
	} {
		token := issuer.Sign(t, jwt.MapClaims{"sub": tc.sub, "nickname": tc.nickname, "aud": "https://api.example", "client_id": "app-id"})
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

func TestLogtoRejectsInvalidTokens(t *testing.T) {
	ts, issuer := newLogtoTestServer(t, "name")
	for _, tc := range []struct {
		name            string
		audience, party any
	}{
		{"missing party", "https://api.example", nil},
		{"wrong party", "https://api.example", "other-app"},
		{"non-string party", "https://api.example", 42},
		{"wrong audience", "https://other.example", "app-id"},
		{"missing audience", nil, "app-id"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			token := issuer.Sign(t, jwt.MapClaims{"sub": "invalid-token", "aud": tc.audience, "client_id": tc.party, "email": "test@example.com"})
			if code, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", token); code != http.StatusUnauthorized {
				t.Fatalf("invalid token: %d %+v", code, body)
			}
		})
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
	code, result = doJSONBody(t, http.MethodDelete, base+"/api/me", token, map[string]string{"confirmation": "DELETE"})
	if code != http.StatusServiceUnavailable || result["code"] != "not_configured" {
		t.Fatalf("confirmed delete: %d %+v", code, result)
	}
	adminToken := issuer.Sign(t, jwt.MapClaims{"sub": adminSub, "aud": "https://api.example", "client_id": "app-id", "email": "admin@example.com"})
	for _, action := range []string{"disable", "enable", "revoke-sessions"} {
		code, result := doJSON(t, http.MethodPost, base+"/api/admin/users/"+body["id"].(string)+"/"+action, adminToken)
		if code != http.StatusServiceUnavailable || result["code"] != "not_configured" {
			t.Fatalf("%s: %d %+v", action, code, result)
		}
	}
	code, after := doJSON(t, http.MethodGet, base+"/api/me", token)
	if code != http.StatusOK || after["id"] != body["id"] || after["status"] != "active" {
		t.Fatalf("after delete: %d %+v", code, after)
	}
}

func TestLogtoLifecycleUnavailable(t *testing.T) {
	ts, issuer := newLogtoTestServer(t, "name")
	assertLogtoLifecycleUnavailable(t, ts.URL, issuer)
}
