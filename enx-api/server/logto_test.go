package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	accountadapters "enx-api/account/adapters"
	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

func TestLogtoTrialIdentityProvisioning(t *testing.T) {
	ts, issuer, db := newLogtoTestServer(t, "name")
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

func signLogtoToken(t *testing.T, issuer *clerktest.ES384Issuer, sub string, extra jwt.MapClaims) string {
	t.Helper()
	claims := jwt.MapClaims{"sub": sub, "aud": "https://api.example", "client_id": "app-id", "email": sub + "@example.com"}
	for k, v := range extra {
		claims[k] = v
	}
	return issuer.Sign(t, claims)
}

func signLogtoTrialToken(t *testing.T, issuer *clerktest.ES384Issuer, sub string, unionID any) string {
	t.Helper()
	var extra jwt.MapClaims
	if unionID != nil {
		extra = jwt.MapClaims{"wechat_unionid": unionID}
	}
	return signLogtoToken(t, issuer, sub, extra)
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

func newLogtoTestServer(t *testing.T, nameClaim string) (*httptest.Server, *clerktest.ES384Issuer, *gorm.DB) {
	t.Helper()
	issuer := clerktest.NewES384Issuer(t)
	cfg := config.Default()
	logtoConfig(cfg, issuer)
	cfg.OIDC.NameClaim = nameClaim
	db := sqlitextest.Open(t)
	ts := httptest.NewServer(setupRouterWithStripe(db, cfg, metrics.New(), nil))
	t.Cleanup(ts.Close)
	return ts, issuer, db
}

func TestLogtoProvisioning(t *testing.T) {
	ts, issuer, _ := newLogtoTestServer(t, "nickname")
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
	ts, issuer, _ := newLogtoTestServer(t, "name")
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
	ts, issuer, _ := newLogtoTestServer(t, "name")
	assertLogtoLifecycleUnavailable(t, ts.URL, issuer)
}

func signLogtoAt(t *testing.T, issuer *clerktest.ES384Issuer, sub string, iat any, extra jwt.MapClaims) string {
	t.Helper()
	merged := jwt.MapClaims{"iat": iat}
	for k, v := range extra {
		merged[k] = v
	}
	return signLogtoToken(t, issuer, sub, merged)
}

func TestLogtoTokenRevocationCutoffEndToEnd(t *testing.T) {
	issuer := clerktest.NewES384Issuer(t)
	cfg := config.Default()
	logtoConfig(cfg, issuer)
	cfg.Clerk.SecretKey = "" // No lifecycle credentials required.
	cfg.User.LastLoginUpdateInterval = 0

	db := sqlitextest.Open(t)
	ts1 := httptest.NewServer(setupRouterWithStripe(db, cfg, metrics.New(), nil))
	t.Cleanup(ts1.Close)
	ts2 := httptest.NewServer(setupRouterWithStripe(db, cfg, metrics.New(), nil))
	t.Cleanup(ts2.Close)

	// Deterministic timestamps with issuer clock 10 minutes ahead of ENX.
	issuerBase := time.Now().Unix() + 600
	beforeRevoke := issuerBase
	duringRevoke := issuerBase + 2
	completionCutoff := issuerBase + 3
	afterRevoke := issuerBase + 4

	// Provision victim (without WeChat unionID yet) and an unaffected second account.
	victimToken := signLogtoAt(t, issuer, "victim", beforeRevoke, jwt.MapClaims{"name": "Original", "image_url": "https://img/orig.png"})
	code, victimBody := doJSON(t, http.MethodGet, ts1.URL+"/api/me", victimToken)
	if code != http.StatusOK {
		t.Fatalf("provision victim: %d %+v", code, victimBody)
	}
	victimID := victimBody["id"].(string)

	otherToken := signLogtoAt(t, issuer, "other", beforeRevoke, nil)
	if code, body := doJSON(t, http.MethodGet, ts1.URL+"/api/me", otherToken); code != http.StatusOK {
		t.Fatalf("provision other: %d %+v", code, body)
	}

	// Without a cutoff, missing and malformed iat keep existing JWT validation.
	for name, iat := range map[string]any{"missing": nil, "string": "not-a-number", "bool": true} {
		tok := signLogtoAt(t, issuer, "victim", iat, nil)
		if code, body := doJSON(t, http.MethodGet, ts1.URL+"/api/me", tok); code != http.StatusOK {
			t.Fatalf("without cutoff (%s iat): %d %+v, want 200", name, code, body)
		}
	}

	// Backdate last_login_time so any allowed request would rewrite it.
	oldLogin := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := db.Model(&sqlitex.User{}).Where("id = ?", victimID).Update("last_login_time", oldLogin).Error; err != nil {
		t.Fatal(err)
	}

	// Persist caller-supplied issuer-aligned completion cutoff.
	users := accountadapters.NewUsers(db)
	if err := users.AdvanceTokensRevokedAt(context.Background(), victimID, completionCutoff); err != nil {
		t.Fatalf("AdvanceTokensRevokedAt: %v", err)
	}

	// Refused tokens (pre-revocation, issued during revocation, same-second,
	// fractional in cutoff second, absent, malformed) return 401 on both routers
	// and leave profile, last-login and WeChat trial association unchanged.
	refused := []struct {
		name   string
		server string
		iat    any
	}{
		{"before revocation", ts1.URL, beforeRevoke},
		{"issued during revocation", ts1.URL, duringRevoke},
		{"same-second re-login", ts1.URL, completionCutoff},
		{"fractional in cutoff second", ts1.URL, float64(completionCutoff) + 0.9},
		{"high-precision fractional in cutoff second", ts1.URL, json.Number(fmt.Sprintf("%d.999999999", completionCutoff))},
		{"second router enforces cutoff", ts2.URL, beforeRevoke},
		{"absent iat with cutoff", ts1.URL, nil},
		{"string malformed iat with cutoff", ts1.URL, "not-a-number"},
		{"bool malformed iat with cutoff", ts1.URL, true},
	}
	for _, tc := range refused {
		t.Run(tc.name, func(t *testing.T) {
			tok := signLogtoAt(t, issuer, "victim", tc.iat, jwt.MapClaims{
				"email":          "mutated@example.com",
				"name":           "Mutated",
				"image_url":      "https://img/mutated.png",
				"wechat_unionid": "oWeChat_ShouldNotAssociate",
			})
			if code, body := doJSON(t, http.MethodGet, tc.server+"/api/me", tok); code != http.StatusUnauthorized {
				t.Fatalf("got %d %+v, want 401", code, body)
			}
		})
	}

	stored, ok, err := users.Get(context.Background(), victimID)
	if err != nil || !ok {
		t.Fatalf("Get victim: %v %v", ok, err)
	}
	if stored.Email != "victim@example.com" || stored.Name != "Original" || stored.AvatarURL != "https://img/orig.png" {
		t.Fatalf("refused token mutated profile: %+v", stored)
	}
	if !stored.LastLoginTime.Equal(oldLogin) {
		t.Fatalf("refused token mutated last_login_time: got %v, want %v", stored.LastLoginTime, oldLogin)
	}
	if hmac, err := users.WeChatTrialIdentityHMAC(context.Background(), victimID); err != nil || hmac != nil {
		t.Fatalf("refused token mutated WeChat trial identity: %v %v", hmac, err)
	}

	// Second account is unaffected.
	if code, body := doJSON(t, http.MethodGet, ts2.URL+"/api/me", otherToken); code != http.StatusOK {
		t.Fatalf("second account: %d %+v, want 200", code, body)
	}

	// Later-issued token succeeds on both routers.
	laterToken := signLogtoAt(t, issuer, "victim", afterRevoke, jwt.MapClaims{"name": "Fresh"})
	for _, base := range []string{ts1.URL, ts2.URL} {
		if code, body := doJSON(t, http.MethodGet, base+"/api/me", laterToken); code != http.StatusOK || body["name"] != "Fresh" {
			t.Fatalf("later token on %s: %d %+v, want 200 with name Fresh", base, code, body)
		}
	}

	// Logto lifecycle remains unavailable without lifecycle credentials.
	assertLogtoLifecycleUnavailable(t, ts1.URL, issuer)
}

func TestLogtoCutoffReadFailureDeniesAccessWithoutWrites(t *testing.T) {
	ts, issuer, db := newLogtoTestServer(t, "name")
	tok := signLogtoAt(t, issuer, "read-fail", time.Now().Unix(), jwt.MapClaims{"name": "Initial"})
	code, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", tok)
	if code != http.StatusOK {
		t.Fatalf("provision: %d %+v", code, body)
	}
	userID := body["id"].(string)

	readDown := errors.New("cutoff read failed")
	remainingReadFailures := 1
	if err := db.Callback().Query().Before("gorm:query").Register("test:fail_cutoff_read", func(tx *gorm.DB) {
		if remainingReadFailures > 0 && tx.Statement.Table == "users" {
			remainingReadFailures--
			_ = tx.AddError(readDown)
		}
	}); err != nil {
		t.Fatal(err)
	}
	writeAttempts := 0
	recordWrite := func(*gorm.DB) {
		writeAttempts++
	}
	if err := db.Callback().Create().Before("gorm:create").Register("test:count_create", recordWrite); err != nil {
		t.Fatal(err)
	}
	if err := db.Callback().Update().Before("gorm:update").Register("test:count_update", recordWrite); err != nil {
		t.Fatal(err)
	}
	if err := db.Callback().Raw().Before("gorm:raw").Register("test:count_raw", recordWrite); err != nil {
		t.Fatal(err)
	}

	mutatingTok := signLogtoAt(t, issuer, "read-fail", time.Now().Unix()+10, jwt.MapClaims{
		"name":           "Mutated",
		"wechat_unionid": "oWeChat_ShouldNotWrite",
	})
	if code, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", mutatingTok); code != http.StatusInternalServerError {
		t.Fatalf("read failure: %d %+v, want 500", code, body)
	}
	if remainingReadFailures != 0 {
		t.Fatalf("expected initial users lookup to fail once, remainingReadFailures=%d", remainingReadFailures)
	}
	if writeAttempts != 0 {
		t.Fatalf("read failure attempted %d account writes, want 0", writeAttempts)
	}

	users := accountadapters.NewUsers(db)
	stored, ok, err := users.Get(context.Background(), userID)
	if err != nil || !ok || stored.Name != "Initial" {
		t.Fatalf("after read failure: stored=%+v ok=%v err=%v, want name Initial", stored, ok, err)
	}
	if hmac, err := users.WeChatTrialIdentityHMAC(context.Background(), userID); err != nil || hmac != nil {
		t.Fatalf("after read failure: WeChat trial identity = %v, %v; want nil", hmac, err)
	}
}

func TestClerkAuthPathIgnoresTokenRevocationCutoff(t *testing.T) {
	env := clerktest.NewEnv(t)
	cfg := config.Default()
	cfg.Clerk = env.Config()
	db := sqlitextest.Open(t)
	ts := httptest.NewServer(setupRouterWithStripe(db, cfg, metrics.New(), nil))
	t.Cleanup(ts.Close)

	now := time.Now().Unix()
	tok := env.SignSessionToken(t, jwt.MapClaims{"sub": "clerk_user", "email": "clerk@example.com", "iat": now})
	code, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", tok)
	if code != http.StatusOK {
		t.Fatalf("provision clerk user: %d %+v", code, body)
	}
	if err := accountadapters.NewUsers(db).AdvanceTokensRevokedAt(context.Background(), body["id"].(string), now+600); err != nil {
		t.Fatal(err)
	}
	if code, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", tok); code != http.StatusOK {
		t.Fatalf("clerk token with cutoff set: %d %+v, want 200", code, body)
	}
}
