package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/account"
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
	t.Run("first", func(t *testing.T) {
		var id string
		for range 2 {
			token := signLogtoTrialToken(t, issuer, "first", unionID)
			status, me := doJSON(t, http.MethodGet, ts.URL+"/api/me", token)
			if status != http.StatusOK || me["id"] == "" || (id != "" && me["id"] != id) {
				t.Fatalf("sign-in: %d %v", status, me)
			}
			id = me["id"].(string)
			got, err := accountadapters.NewUsers(db).WeChatTrialIdentityHMAC(context.Background(), id)
			if err != nil || got == nil || *got != digest {
				t.Fatalf("stored association = %v, %v", got, err)
			}
			status, billing := doJSON(t, http.MethodGet, ts.URL+"/api/billing/me", token)
			if status != http.StatusOK || billing["credits"].(map[string]any)["trialBalance"] != float64(100) {
				t.Fatalf("billing: %d %v, want trial 100", status, billing)
			}
		}
	})
	for _, tc := range []struct {
		name  string
		claim any
	}{
		{"absent", nil},
		{"numeric", 42},
		{"blank", " "},
		{"email", "pat@example.com"},
		{"malformed", "bad value"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			token := signLogtoTrialToken(t, issuer, tc.name, tc.claim)
			status, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", token)
			assertProvisioningFailure(t, status, body, http.StatusForbidden, "wechat_identity_required")
			var users int64
			if err := db.Table("users").Where("auth_subject = ?", tc.name).Count(&users).Error; err != nil || users != 0 {
				t.Fatalf("users = %d, %v", users, err)
			}
		})
	}
	t.Run("purchased credits without an association", func(t *testing.T) {
		if err := db.Exec("INSERT INTO users (id, auth_subject, email, name, status) VALUES ('absent-user', 'absent-credits', 'absent@example.com', 'Kept', 'active')").Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&sqlitex.CreditAccount{UserId: "absent-user", TopupBalance: 25}).Error; err != nil {
			t.Fatal(err)
		}
		token := signLogtoTrialToken(t, issuer, "absent-credits", nil)
		status, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", token)
		assertProvisioningFailure(t, status, body, http.StatusForbidden, "wechat_identity_required")
		var topup int64
		if err := db.Raw("SELECT topup_balance FROM credit_accounts WHERE user_id = 'absent-user'").Scan(&topup).Error; err != nil || topup != 25 {
			t.Fatalf("topup = %d, %v", topup, err)
		}
		hmac, err := accountadapters.NewUsers(db).WeChatTrialIdentityHMAC(context.Background(), "absent-user")
		if err != nil || hmac != nil {
			t.Fatalf("association = %v, %v", hmac, err)
		}
	})
	t.Run("late association does not backfill the trial", func(t *testing.T) {
		if err := db.Exec("INSERT INTO users (id, auth_subject, email, name, status) VALUES ('late-user', 'late', 'late@example.com', 'Late', 'active')").Error; err != nil {
			t.Fatal(err)
		}
		token := signLogtoTrialToken(t, issuer, "late", unionID)
		status, me := doJSON(t, http.MethodGet, ts.URL+"/api/me", token)
		if status != http.StatusOK || me["id"] != "late-user" {
			t.Fatalf("sign-in: %d %v", status, me)
		}
		got, err := accountadapters.NewUsers(db).WeChatTrialIdentityHMAC(context.Background(), "late-user")
		if err != nil || got == nil || *got != digest {
			t.Fatalf("stored association = %v, %v", got, err)
		}
		status, billing := doJSON(t, http.MethodGet, ts.URL+"/api/billing/me", token)
		if status != http.StatusOK || billing["credits"].(map[string]any)["trialBalance"] != float64(0) {
			t.Fatalf("billing: %d %v, want trial 0", status, billing)
		}
	})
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
		token := issuer.Sign(t, jwt.MapClaims{"sub": tc.sub, "nickname": tc.nickname, "aud": "https://api.example", "client_id": "app-id", "wechat_unionid": tc.sub})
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

func provisioningTestConfig(t *testing.T, provider string) (*config.Config, func(jwt.MapClaims) string) {
	t.Helper()
	cfg := config.Default()
	if provider == "logto" {
		issuer := clerktest.NewES384Issuer(t)
		logtoConfig(cfg, issuer)
		return cfg, func(claims jwt.MapClaims) string {
			return signLogtoToken(t, issuer, "provisioning", claims)
		}
	}
	env := clerktest.NewEnv(t)
	cfg.Clerk = env.Config()
	cfg.Account.EmailHMACKey = "test-hmac"
	return cfg, func(claims jwt.MapClaims) string {
		claims["sub"] = "provisioning"
		return env.SignSessionToken(t, claims)
	}
}

func assertProvisioningRows(t *testing.T, db *gorm.DB, users, emailGrants, weChatGrants int64) {
	t.Helper()
	for table, want := range map[string]int64{
		"users": users, "credit_accounts": emailGrants + weChatGrants,
		"trial_grants": emailGrants, "wechat_trial_grants": weChatGrants,
	} {
		var got int64
		if err := db.Table(table).Count(&got).Error; err != nil || got != want {
			t.Fatalf("%s count = %d, err = %v, want %d", table, got, err, want)
		}
	}
}

func TestExplicitOnlyOrdinarySignInRequiresAnAccount(t *testing.T) {
	for _, provider := range []string{"clerk", "logto"} {
		t.Run(provider, func(t *testing.T) {
			cfg, sign := provisioningTestConfig(t, provider)
			cfg.Account.ProvisioningMode = config.ProvisioningExplicitOnly
			db := sqlitextest.Open(t)
			ts, closeServer := e2eServer(t, db, cfg)
			defer closeServer()
			for name, email := range map[string]any{"with email": "user@example.test", "without email": nil} {
				t.Run(name, func(t *testing.T) {
					token := sign(jwt.MapClaims{"email": email, "wechat_unionid": "test-union"})
					status, body := doJSON(t, http.MethodGet, ts.URL+"/api/me", token)
					assertProvisioningFailure(t, status, body, http.StatusForbidden, "account_missing")
					assertProvisioningRows(t, db, 0, 0, 0)
				})
			}
		})
	}
}

func assertProvisioningFailure(t *testing.T, status int, body map[string]any, wantStatus int, code string) {
	t.Helper()
	message, _ := body["message"].(string)
	if status != wantStatus || len(body) != 3 || body["success"] != false || body["code"] != code || message == "" {
		t.Fatalf("response = %d %v, want %d %s", status, body, wantStatus, code)
	}
}

func TestOrdinarySignInPreservesExistingAccountsAcrossModes(t *testing.T) {
	for _, tc := range []struct {
		provider                  string
		emailGrants, weChatGrants int64
	}{
		{"clerk", 1, 0},
		{"logto", 0, 1},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			cfg, sign := provisioningTestConfig(t, tc.provider)
			db := sqlitextest.Open(t)
			legacy, closeLegacy := e2eServer(t, db, cfg)
			defer closeLegacy()
			token := sign(jwt.MapClaims{"email": "user@example.test", "name": "Initial", "wechat_unionid": "test-union"})
			status, body := doJSON(t, http.MethodGet, legacy.URL+"/api/me", token)
			userID, _ := body["id"].(string)
			if status != http.StatusOK || userID == "" || body["name"] != "Initial" {
				t.Fatalf("default provisioning: %d %v", status, body)
			}
			assertProvisioningRows(t, db, 1, tc.emailGrants, tc.weChatGrants)
			for _, mode := range []string{config.ProvisioningLegacy, config.ProvisioningExplicitOnly} {
				t.Run(mode, func(t *testing.T) {
					servingCfg := *cfg
					servingCfg.Account.ProvisioningMode = mode
					ts, closeServer := e2eServer(t, db, &servingCfg)
					defer closeServer()
					changed := sign(jwt.MapClaims{"name": mode})
					status, me := doJSON(t, http.MethodGet, ts.URL+"/api/me", changed)
					if status != http.StatusOK || me["id"] != userID || me["name"] != mode {
						t.Fatalf("existing account: %d %v, want ID %s and name %s", status, me, userID, mode)
					}
					assertProvisioningRows(t, db, 1, tc.emailGrants, tc.weChatGrants)
				})
			}
		})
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
	token := issuer.Sign(t, jwt.MapClaims{"sub": "lifecycle-user", "aud": "https://api.example", "client_id": "app-id", "email": "lifecycle@example.com", "wechat_unionid": "lifecycle-user"})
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
	adminToken := issuer.Sign(t, jwt.MapClaims{"sub": adminSub, "aud": "https://api.example", "client_id": "app-id", "email": "admin@example.com", "wechat_unionid": "oWeChat-Admin"})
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
	for _, mode := range []string{config.ProvisioningLegacy, config.ProvisioningExplicitOnly} {
		t.Run(mode, func(t *testing.T) { testLogtoTokenRevocationCutoff(t, mode) })
	}
}

func testLogtoTokenRevocationCutoff(t *testing.T, mode string) {
	t.Helper()
	issuer := clerktest.NewES384Issuer(t)
	cfg := config.Default()
	logtoConfig(cfg, issuer)
	cfg.Clerk.SecretKey = "" // No lifecycle credentials required.
	cfg.User.LastLoginUpdateInterval = 0

	db := sqlitextest.Open(t)
	legacy, closeLegacy := e2eServer(t, db, cfg)
	t.Cleanup(closeLegacy)

	// Deterministic timestamps with issuer clock 10 minutes ahead of ENX.
	issuerBase := time.Now().Unix() + 600
	beforeRevoke := issuerBase
	duringRevoke := issuerBase + 2
	completionCutoff := issuerBase + 3
	afterRevoke := issuerBase + 4

	// Provision the victim with a verified UnionID and an unaffected second account.
	victimToken := signLogtoAt(t, issuer, "victim", beforeRevoke, jwt.MapClaims{"name": "Original", "image_url": "https://img/orig.png", "wechat_unionid": "oWeChat_Victim"})
	code, victimBody := doJSON(t, http.MethodGet, legacy.URL+"/api/me", victimToken)
	if code != http.StatusOK {
		t.Fatalf("provision victim: %d %+v", code, victimBody)
	}
	victimID := victimBody["id"].(string)

	otherToken := signLogtoAt(t, issuer, "other", beforeRevoke, jwt.MapClaims{"wechat_unionid": "oWeChat_Other"})
	if code, body := doJSON(t, http.MethodGet, legacy.URL+"/api/me", otherToken); code != http.StatusOK {
		t.Fatalf("provision other: %d %+v", code, body)
	}
	servingCfg := *cfg
	servingCfg.Account.ProvisioningMode = mode
	ts1, closeFirst := e2eServer(t, db, &servingCfg)
	t.Cleanup(closeFirst)
	ts2, closeSecond := e2eServer(t, db, &servingCfg)
	t.Cleanup(closeSecond)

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
	wantHMAC := account.NewEmailHMAC("test-hmac").OfWeChatUnionID("oWeChat_Victim")
	if hmac, err := users.WeChatTrialIdentityHMAC(context.Background(), victimID); err != nil || hmac == nil || *hmac != wantHMAC {
		t.Fatalf("refused token mutated WeChat trial identity: %v %v", hmac, err)
	}

	// Second account is unaffected.
	if code, body := doJSON(t, http.MethodGet, ts2.URL+"/api/me", otherToken); code != http.StatusOK {
		t.Fatalf("second account: %d %+v, want 200", code, body)
	}

	// Later-issued token succeeds on both routers.
	laterToken := signLogtoAt(t, issuer, "victim", afterRevoke, jwt.MapClaims{"name": "Fresh"})
	for _, base := range []string{ts1.URL, ts2.URL} {
		if code, body := doJSON(t, http.MethodGet, base+"/api/me", laterToken); code != http.StatusOK || body["name"] != "Fresh" || body["id"] != victimID {
			t.Fatalf("later token on %s: %d %+v, want 200 with name Fresh and ID %s", base, code, body, victimID)
		}
	}
}

func TestOrdinarySignInSubjectLookupFailure(t *testing.T) {
	for _, tc := range []struct {
		provider, mode string
		recover        bool
	}{
		{"clerk", config.ProvisioningLegacy, true},
		{"clerk", config.ProvisioningExplicitOnly, false},
		{"logto", config.ProvisioningLegacy, false},
		{"logto", config.ProvisioningExplicitOnly, false},
	} {
		t.Run(tc.provider+"/"+tc.mode, func(t *testing.T) {
			cfg, sign := provisioningTestConfig(t, tc.provider)
			db := sqlitextest.Open(t)
			legacy, closeLegacy := e2eServer(t, db, cfg)
			defer closeLegacy()
			tok := sign(jwt.MapClaims{"email": "user@example.test", "name": "Initial", "wechat_unionid": "test-union"})
			status, body := doJSON(t, http.MethodGet, legacy.URL+"/api/me", tok)
			userID, _ := body["id"].(string)
			if status != http.StatusOK || userID == "" {
				t.Fatalf("provision: %d %v", status, body)
			}
			servingCfg := *cfg
			servingCfg.Account.ProvisioningMode = tc.mode
			ts, closeServer := e2eServer(t, db, &servingCfg)
			defer closeServer()

			var lookupFailed atomic.Bool
			if err := db.Callback().Query().Before("gorm:query").Register("test:fail_subject_lookup", func(tx *gorm.DB) {
				if tx.Statement.Table == "users" && lookupFailed.CompareAndSwap(false, true) {
					_ = tx.AddError(errors.New("subject lookup failed"))
				}
			}); err != nil {
				t.Fatal(err)
			}
			var writes, inserts atomic.Int64
			recordWrite := func(*gorm.DB) { writes.Add(1) }
			if err := db.Callback().Create().Before("gorm:create").Register("test:count_create", func(tx *gorm.DB) {
				inserts.Add(1)
				recordWrite(tx)
			}); err != nil {
				t.Fatal(err)
			}
			if err := db.Callback().Update().Before("gorm:update").Register("test:count_update", recordWrite); err != nil {
				t.Fatal(err)
			}
			if err := db.Callback().Raw().Before("gorm:raw").Register("test:count_raw", recordWrite); err != nil {
				t.Fatal(err)
			}

			tok = sign(jwt.MapClaims{"email": "user@example.test", "name": "Updated", "wechat_unionid": "test-union"})
			status, body = doJSON(t, http.MethodGet, ts.URL+"/api/me", tok)
			if !lookupFailed.Load() {
				t.Fatal("expected first users lookup to fail")
			}
			wantName := "Initial"
			switch {
			case tc.recover:
				wantName = "Updated"
				if status != http.StatusOK || body["id"] != userID || body["name"] != wantName || inserts.Load() != 1 {
					t.Fatalf("insert conflict recovery = %d %v, inserts = %d, want original ID %s and updated profile", status, body, inserts.Load(), userID)
				}
			case tc.mode == config.ProvisioningExplicitOnly:
				assertProvisioningFailure(t, status, body, http.StatusInternalServerError, "internal_error")
			default:
				if status != http.StatusInternalServerError || len(body) != 1 || body["error"] != "internal server error" {
					t.Fatalf("legacy lookup failure = %d %v", status, body)
				}
			}
			if !tc.recover && writes.Load() != 0 {
				t.Fatalf("read failure attempted %d writes, want 0", writes.Load())
			}
			users := accountadapters.NewUsers(db)
			stored, ok, err := users.Get(context.Background(), userID)
			if err != nil || !ok || stored.Name != wantName {
				t.Fatalf("after read failure: stored=%+v ok=%v err=%v, want name %s", stored, ok, err, wantName)
			}
			var wantHMAC *string
			var emailGrants, weChatGrants int64
			if tc.provider == "logto" {
				digest := account.NewEmailHMAC("test-hmac").OfWeChatUnionID("test-union")
				wantHMAC = &digest
				weChatGrants = 1
			} else {
				emailGrants = 1
			}
			hmac, err := users.WeChatTrialIdentityHMAC(context.Background(), userID)
			if err != nil || (wantHMAC == nil && hmac != nil) || (wantHMAC != nil && (hmac == nil || *hmac != *wantHMAC)) {
				t.Fatalf("after read failure: WeChat trial identity = %v, %v; want %v", hmac, err, wantHMAC)
			}
			assertProvisioningRows(t, db, 1, emailGrants, weChatGrants)
		})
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
