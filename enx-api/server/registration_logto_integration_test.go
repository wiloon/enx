//go:build integration

package server

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"github.com/golang-jwt/jwt/v5"
)

const registrationWebsite = "https://website.example.test"
const logtoReturnPath = registrationPath + "/logto"

func logtoRegistrationConfig(t *testing.T, exchange http.HandlerFunc) (*config.Config, *http.Client, *clerktest.ES384Issuer) {
	t.Helper()
	issuer := clerktest.NewES384Issuer(t)
	jwks, err := url.Parse(issuer.JWKSURL)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.Handle("/oidc/jwks", httputil.NewSingleHostReverseProxy(jwks))
	mux.HandleFunc("/oidc/token", exchange)
	idp := httptest.NewTLSServer(mux)
	t.Cleanup(idp.Close)
	cfg := registrationTestConfig()
	logtoConfig(cfg, issuer)
	cfg.OIDC.Issuer = idp.URL + "/oidc"
	cfg.OIDC.JWKSURL = cfg.OIDC.Issuer + "/jwks"
	cfg.Account.RegistrationApps[0].Issuer = cfg.OIDC.Issuer
	cfg.Account.LogtoRegistration = config.OAuthRegistration{WebsiteOrigin: registrationWebsite, ClientID: "app-id", ClientSecret: "fixture-secret"}
	return cfg, idp.Client(), issuer
}

func registrationRelayRequest(router http.Handler, method, path, origin string, cookie *http.Cookie, body string, bearer ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, registrationWebsite+path, strings.NewReader(body))
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if len(bearer) != 0 {
		req.Header.Set("Authorization", "Bearer "+bearer[0])
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	if method == http.MethodGet {
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		req.Header.Set("Sec-Fetch-Mode", "navigate")
		req.Header.Set("Sec-Fetch-Dest", "document")
		if origin == registrationWebsite {
			req.Header.Set("Sec-Fetch-Site", "same-origin")
		}
		if origin != "" {
			req.Header.Set("Sec-Fetch-Mode", "cors")
			req.Header.Set("Sec-Fetch-Dest", "empty")
		}
	}
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	return res
}

type registrationStartResponse struct {
	Attempt, Handoff string
	ExpiresAt        int64 `json:"expires_at"`
}

func startLogtoRegistration(t *testing.T, router http.Handler) (registrationStartResponse, url.Values, *http.Cookie) {
	t.Helper()
	res := registrationRelayRequest(router, http.MethodPost, registrationPath+"/start", registrationWebsite, nil, `{"provider":"logto","app":"web"}`)
	var start registrationStartResponse
	cookies := res.Result().Cookies()
	if res.Code != http.StatusOK || json.Unmarshal(res.Body.Bytes(), &start) != nil || start.Attempt == "" || start.ExpiresAt == 0 || len(cookies) != 1 {
		t.Fatalf("Logto start status %d, body %s", res.Code, res.Body)
	}
	handoff, err := url.Parse(start.Handoff)
	if err != nil {
		t.Fatal(err)
	}
	return start, handoff.Query(), cookies[0]
}

func TestLogtoRegistrationStart(t *testing.T) {
	cfg, client, _ := logtoRegistrationConfig(t, http.NotFound)
	router := setupRouterWithRecordingIndex(sqlitextest.Open(t), cfg, metrics.New(), nil, nil, nil, nil, nil, nil, client)
	_, query, cookie := startLogtoRegistration(t, router)
	if query.Get("resource") != "https://api.example" || query.Get("redirect_uri") != registrationWebsite+logtoReturnPath+"/callback" ||
		query.Get("client_id") != "app-id" || query.Get("response_type") != "code" || query.Get("state") == "" ||
		query.Get("nonce") == "" || query.Get("code_challenge") == "" || query.Get("code_challenge_method") != "S256" {
		t.Fatal("incorrect Logto authorization parameters")
	}
	if !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode || cookie.Domain != "" || cookie.MaxAge <= 0 {
		t.Fatal("incorrect browser correlation cookie")
	}
}

func TestLogtoRegistrationReturnAndRedeem(t *testing.T) {
	for _, tc := range []struct {
		unionID, method string
	}{
		{"union-from-resource-token", "wechat"},
		{"", "wechat"},
		{"union-from-resource-token", ""},
	} {
		t.Run("union="+tc.unionID+"/method="+tc.method, func(t *testing.T) {
			email := ""
			if tc.unionID != "" {
				email = "verified@example.test"
			}
			var cfg *config.Config
			var issuer *clerktest.ES384Issuer
			var query url.Values
			var exchanges atomic.Int32
			ready := make(chan struct{})
			cfg, client, issuer := logtoRegistrationConfig(t, func(w http.ResponseWriter, r *http.Request) {
				select {
				case <-ready:
				case <-r.Context().Done():
					return
				}
				exchanges.Add(1)
				id, secret, basic := r.BasicAuth()
				if err := r.ParseForm(); err != nil || !basic || id != "app-id" || secret != "fixture-secret" || r.Method != http.MethodPost ||
					r.Form.Get("resource") != "https://api.example" || r.Form.Get("grant_type") != "authorization_code" ||
					r.Form.Get("redirect_uri") != registrationWebsite+logtoReturnPath+"/callback" {
					t.Error("incorrect Logto token exchange request")
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				verifier := r.Form.Get("code_verifier")
				challenge := sha256.Sum256([]byte(verifier))
				if len(verifier) < 43 || base64.RawURLEncoding.EncodeToString(challenge[:]) != query.Get("code_challenge") {
					t.Error("exchange verifier does not match authorization challenge")
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				idClaims := jwt.MapClaims{"iss": cfg.OIDC.Issuer, "aud": "app-id", "sub": registrationSubject, "nonce": query.Get("nonce")}
				if email != "" {
					idClaims["email"], idClaims["email_verified"] = email, true
				}
				resourceClaims := jwt.MapClaims{
					"iss": cfg.OIDC.Issuer, "email": "", "wechat_unionid": tc.unionID, "openid": "never-a-trial-key",
				}
				if tc.method != "" {
					resourceClaims["registration_method"] = tc.method
				}
				switch r.Form.Get("code") {
				case "wrong-nonce":
					idClaims["nonce"] = "ordinary-session"
				case "wrong-client":
					idClaims["aud"] = "other-app"
				case "wrong-subject":
					idClaims["sub"] = "different-user"
				case "wrong-resource":
					resourceClaims["aud"] = "https://other-api.example"
				case "wrong-issuer":
					resourceClaims["iss"] = "https://other-issuer.example/oidc"
				case "expired-token":
					resourceClaims["exp"] = time.Now().Add(-time.Second).Unix()
				}
				idToken := issuer.Sign(t, idClaims)
				access := signLogtoToken(t, issuer, registrationSubject, resourceClaims)
				if r.Form.Get("code") == "invalid-signature" {
					access += "bad"
				}
				if err := json.NewEncoder(w).Encode(map[string]string{"id_token": idToken, "access_token": access}); err != nil {
					t.Error(err)
				}
			})
			cfg.Account.ProvisioningMode = config.ProvisioningExplicitOnly
			const extension = "chrome-extension://allowed-extension"
			cfg.Clerk.AuthorizedParties = []string{extension}
			db := sqlitextest.Open(t)
			router := setupRouterWithRecordingIndex(db, cfg, metrics.New(), nil, nil, nil, nil, nil, nil, client)
			start, params, cookie := startLogtoRegistration(t, router)
			query = params
			close(ready)
			call := func(code, state string, browser *http.Cookie) *httptest.ResponseRecorder {
				return registrationRelayRequest(router, http.MethodGet,
					logtoReturnPath+"/callback?code="+code+"&state="+url.QueryEscape(state), "", browser, "")
			}
			state := query.Get("state")
			assertDenied := func(t *testing.T, res *httptest.ResponseRecorder) {
				t.Helper()
				if res.Code != http.StatusForbidden || res.Header().Get("Location") != "" {
					t.Fatalf("callback rejection status %d", res.Code)
				}
			}
			ordinary := httptest.NewRequest(http.MethodGet, registrationWebsite+logtoReturnPath+"/completion?attempt="+start.Attempt, nil)
			ordinary.Header.Set("Authorization", "Bearer "+signLogtoToken(t, issuer, registrationSubject, jwt.MapClaims{"iss": cfg.OIDC.Issuer}))
			ordinary.AddCookie(cookie)
			rejected := httptest.NewRecorder()
			router.ServeHTTP(rejected, ordinary)
			assertDenied(t, rejected)
			assertDenied(t, call("no-cookie", state, nil))
			assertDenied(t, call("different-browser", state, &http.Cookie{Name: cookie.Name, Value: "other-browser"}))
			assertDenied(t, call("wrong-state", state+"tampered", cookie))
			changeAttempt := func(column string, value any) {
				t.Helper()
				if err := db.Model(&schema.RegistrationAttempt{}).Where("id = ?", start.Attempt).Update(column, value).Error; err != nil {
					t.Fatal(err)
				}
			}
			changeAttempt("deployment", "other-deployment")
			assertDenied(t, call("wrong-scope", state, cookie))
			changeAttempt("deployment", "test")
			changeAttempt("expires_at", time.Now().Add(-time.Second).Unix())
			assertDenied(t, call("expired-attempt", state, cookie))
			changeAttempt("expires_at", start.ExpiresAt)
			if exchanges.Load() != 0 {
				t.Fatal("invalid attempt or browser reached token exchange")
			}
			for _, code := range []string{"wrong-nonce", "wrong-client", "wrong-subject", "wrong-resource", "wrong-issuer", "expired-token", "invalid-signature"} {
				t.Run(code, func(t *testing.T) { assertDenied(t, call(code, state, cookie)) })
			}
			callback := call("signed-in-code", state, cookie)
			location := logtoReturnPath + "/completion?attempt=" + start.Attempt
			if callback.Code != http.StatusSeeOther || callback.Header().Get("Location") != registrationWebsite+location {
				t.Fatalf("callback status %d, body %s", callback.Code, callback.Body)
			}
			for _, request := range []struct {
				origin string
				cookie *http.Cookie
			}{{"", nil}, {extension, cookie}} {
				denied := registrationRelayRequest(router, http.MethodGet, location, request.origin, request.cookie, "")
				if denied.Code != http.StatusForbidden || strings.Contains(denied.Body.String(), "confirmation\":") {
					t.Fatal("completion exposed credentials to an unrelated browser or origin")
				}
			}
			completion := registrationRelayRequest(router, http.MethodGet, location, "", cookie, "")
			var result struct {
				Attempt, Subject, Confirmation string
				ExpiresAt                      int64 `json:"expires_at"`
			}
			if completion.Code != http.StatusOK || json.Unmarshal(completion.Body.Bytes(), &result) != nil ||
				result.Attempt != start.Attempt || result.Subject != registrationSubject || result.Confirmation == "" ||
				result.ExpiresAt != start.ExpiresAt || completion.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("incorrect completion, status %d", completion.Code)
			}
			ts := httptest.NewServer(router)
			t.Cleanup(ts.Close)
			status, confirmed := doJSONBody(t, http.MethodPost, ts.URL+registrationPath+"/confirm", "", map[string]any{
				"attempt": result.Attempt, "confirmation": result.Confirmation, "confirm": true,
			})
			if status != http.StatusOK || confirmed["evidence"] == nil {
				t.Fatalf("confirm status %d", status)
			}
			status, redeemed := doJSONBody(t, http.MethodPost, ts.URL+registrationPath, "", map[string]any{"provider": "logto", "evidence": confirmed["evidence"]})
			if tc.unionID == "" {
				assertRegistrationFailure(t, status, redeemed, http.StatusForbidden, "wechat_identity_required")
				assertProvisioningRows(t, db, 0, 0, 0)
			} else if status != http.StatusOK || redeemed["id"] == nil {
				t.Fatalf("redeem status %d, body %v", status, redeemed)
			} else {
				assertProvisioningRows(t, db, 1, 0, 1)
				id, _ := redeemed["id"].(string)
				assertStoredRegistrationMethod(t, db, id, tc.method)
			}
			var attempt schema.RegistrationAttempt
			if err := db.Take(&attempt).Error; err != nil || attempt.Identity.Method != tc.method || attempt.Identity.Email != email {
				t.Fatal("verified registration profile did not preserve method and optional email")
			}
			// This issuer's JWKS is served over a test TLS certificate the session
			// verifier's default client does not trust, so list, detail and /api/me
			// are asserted from the Logto registration fixture instead.
		})
	}
}

func TestLogtoRegistrationUnavailableBeforeAllocation(t *testing.T) {
	base, client, _ := logtoRegistrationConfig(t, http.NotFound)
	db := sqlitextest.Open(t)
	for _, tc := range []struct {
		name, origin, app string
		change            func(*config.Config)
	}{
		{"missing credentials", registrationWebsite, "web", func(c *config.Config) { c.Account.LogtoRegistration.ClientSecret = "" }},
		{"inactive provider", registrationWebsite, "web", func(c *config.Config) { c.AuthProvider = "clerk" }},
		{"different issuer", registrationWebsite, "web", func(c *config.Config) { c.OIDC.Issuer = "https://other.example/oidc" }},
		{"different JWKS", registrationWebsite, "web", func(c *config.Config) { c.OIDC.JWKSURL += "/other" }},
		{"missing resource", registrationWebsite, "web", func(c *config.Config) { c.OIDC.Audience = "" }},
		{"different origin", "https://other.example", "web", func(*config.Config) {}},
		{"unlisted app", registrationWebsite, "other", func(*config.Config) {}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := *base
			tc.change(&cfg)
			router := setupRouterWithRecordingIndex(db, &cfg, metrics.New(), nil, nil, nil, nil, nil, nil, client)
			res := registrationRelayRequest(router, http.MethodPost, registrationPath+"/start", tc.origin, nil, `{"provider":"logto","app":"`+tc.app+`"}`)
			var body map[string]any
			if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			assertRegistrationFailure(t, res.Code, body, http.StatusForbidden, "registration_provider_unavailable")
			deletionCount(t, db, "SELECT count(*) FROM registration_attempts", 0)
		})
	}
}
