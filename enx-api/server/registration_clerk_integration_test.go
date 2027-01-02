//go:build integration

package server

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	sqlitextest "enx-api/schema/schematest"

	"github.com/golang-jwt/jwt/v5"
)

const clerkReturnPath = registrationPath + "/clerk"

func clerkRegistrationConfig(keys *clerktest.Env) *config.Config {
	cfg := registrationTestConfig()
	cfg.Clerk = keys.Config()
	cfg.Clerk.AuthorizedParties = []string{registrationWebsite}
	cfg.Account.EmailHMACKey = "test-hmac"
	cfg.Account.RegistrationApps[0] = config.RegistrationApp{Provider: "clerk", App: "web", Issuer: keys.Issuer, Deployment: "test"}
	cfg.Account.ClerkRegistration = config.OAuthRegistration{WebsiteOrigin: registrationWebsite, ClientID: "clerk-client", ClientSecret: "fixture-secret"}
	return cfg
}

func TestClerkRegistrationStart(t *testing.T) {
	cfg := clerkRegistrationConfig(clerktest.NewEnv(t))
	router := setupRouterWithClients(sqlitextest.Open(t), cfg, metrics.New(), nil, nil)
	res := registrationRelayRequest(router, http.MethodPost, registrationPath+"/start", registrationWebsite, nil, `{"provider":"clerk","app":"web"}`)
	var start registrationStartResponse
	if res.Code != http.StatusOK || json.Unmarshal(res.Body.Bytes(), &start) != nil || start.Attempt == "" {
		t.Fatalf("start = %d %s", res.Code, res.Body)
	}
	handoff, err := url.Parse(start.Handoff)
	if err != nil {
		t.Fatal(err)
	}
	query := handoff.Query()
	if handoff.Host != "enx.clerk.accounts.dev" || handoff.Path != "/oauth/authorize" ||
		query.Get("client_id") != "clerk-client" || query.Get("redirect_uri") != registrationWebsite+clerkReturnPath+"/callback" ||
		query.Get("nonce") == "" || query.Get("state") == "" || query.Get("code_challenge_method") != "S256" || query.Get("code_challenge") == "" {
		t.Fatal("incorrect Clerk authorization request")
	}
	cookies := res.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].Secure || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteLaxMode ||
		cookies[0].Domain != "" || cookies[0].Path != "/" || cookies[0].Expires.Unix() != start.ExpiresAt {
		t.Fatal("incorrect browser binding cookie")
	}
}

func TestClerkRegistrationCompletesThroughWebsite(t *testing.T) {
	keys := clerktest.NewEnv(t)
	var activeAuthorization atomic.Value
	idp := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authorization, _ := activeAuthorization.Load().(url.Values)
		clientID, secret, basic := r.BasicAuth()
		err := r.ParseForm()
		challenge := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
		if err != nil || r.Method != http.MethodPost || r.URL.Path != "/oauth/token" || !basic ||
			clientID != "clerk-client" || secret != "fixture-secret" || r.Form.Get("resource") != "" ||
			r.Form.Get("redirect_uri") != registrationWebsite+clerkReturnPath+"/callback" ||
			r.Form.Get("grant_type") != "authorization_code" || base64.RawURLEncoding.EncodeToString(challenge[:]) != authorization.Get("code_challenge") {
			t.Error("incorrect Clerk token exchange")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		claims := jwt.MapClaims{
			"sub": registrationSubject, "aud": "clerk-client", "nonce": authorization.Get("nonce"),
			"azp": nil, "email": "primary@example.test", "email_verified": true, "registration_method": "google",
		}
		switch r.Form.Get("code") {
		case "wrong-audience":
			claims["aud"] = "website-audience"
		case "wrong-nonce":
			claims["nonce"] = "another-transaction"
		case "wrong-issuer":
			claims["iss"] = "https://other.example"
		case "missing-subject":
			delete(claims, "sub")
		case "expired-token":
			claims["exp"] = time.Now().Add(-time.Second).Unix()
		case "missing-expiry":
			claims["exp"] = nil
		case "unverified-email":
			claims["email_verified"] = false
		}
		token := keys.SignSessionToken(t, claims)
		if r.Form.Get("code") == "wrong-signature" {
			token += "invalid"
		}
		if err := json.NewEncoder(w).Encode(map[string]string{"id_token": token}); err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(idp.Close)
	keys.Issuer, keys.AuthorizedParty = idp.URL, registrationWebsite
	cfg := clerkRegistrationConfig(keys)
	cfg.Admin.AuthSubjects = []string{adminSub}
	db := sqlitextest.Open(t)
	router := setupRouterWithRecordingIndex(db, cfg, metrics.New(), nil, nil, nil, nil, nil, nil, idp.Client())
	post := func(path, body string) *httptest.ResponseRecorder {
		return registrationRelayRequest(router, http.MethodPost, registrationPath+path, registrationWebsite, nil, body)
	}
	startAttempt := func(t *testing.T, body string) (registrationStartResponse, string, *http.Cookie) {
		t.Helper()
		started := post("/start", body)
		var start registrationStartResponse
		cookies := started.Result().Cookies()
		if started.Code != http.StatusOK || json.Unmarshal(started.Body.Bytes(), &start) != nil || start.Attempt == "" || len(cookies) != 1 {
			t.Fatalf("start = %d %s", started.Code, started.Body)
		}
		handoff, err := url.Parse(start.Handoff)
		if err != nil {
			t.Fatal(err)
		}
		authorization := handoff.Query()
		activeAuthorization.Store(authorization)
		return start, authorization.Get("state"), cookies[0]
	}
	start, state, cookie := startAttempt(t, `{"provider":"clerk","app":"web","return_to":"/invite/ABCD1234"}`)
	callback := func(code, state string, browser *http.Cookie) *httptest.ResponseRecorder {
		path := clerkReturnPath + "/callback?code=" + code + "&state=" + url.QueryEscape(state)
		return registrationRelayRequest(router, http.MethodGet, path, "", browser, "")
	}
	session := keys.SignSessionToken(t, jwt.MapClaims{"sub": registrationSubject, "email": "session@example.test"})
	completion := func(browser *http.Cookie, token ...string) *httptest.ResponseRecorder {
		return registrationRelayRequest(router, http.MethodGet, clerkReturnPath+"/completion?attempt="+start.Attempt, registrationWebsite, browser, "", token...)
	}
	wantStatus := func(t *testing.T, res *httptest.ResponseRecorder, status int) {
		t.Helper()
		if res.Code != status {
			t.Fatalf("status = %d, want %d", res.Code, status)
		}
	}
	wantRedirect := func(t *testing.T, res *httptest.ResponseRecorder, path, attempt string) {
		t.Helper()
		wantStatus(t, res, http.StatusSeeOther)
		if got, want := res.Header().Get("Location"), registrationWebsite+path+"?attempt="+attempt; got != want {
			t.Fatalf("callback Location = %q, want %q", got, want)
		}
	}
	wantStatus(t, completion(cookie, session), http.StatusForbidden)
	for _, code := range []string{"wrong-audience", "wrong-nonce", "wrong-issuer", "missing-subject", "expired-token", "missing-expiry", "wrong-signature", "unverified-email"} {
		t.Run(code, func(t *testing.T) { wantStatus(t, callback(code, state, cookie), http.StatusForbidden) })
	}
	t.Run("wrong attempt binding", func(t *testing.T) {
		wantStatus(t, callback("valid", state+"other", cookie), http.StatusForbidden)
		wantStatus(t, callback("valid", state, &http.Cookie{Name: cookie.Name, Value: "other-browser"}), http.StatusForbidden)
		deletionSQL(t, db, "UPDATE registration_attempts SET expires_at = 1 WHERE id = ?", start.Attempt)
		wantStatus(t, callback("valid", state, cookie), http.StatusForbidden)
		deletionSQL(t, db, "UPDATE registration_attempts SET expires_at = ? WHERE id = ?", start.ExpiresAt, start.Attempt)
	})
	wantRedirect(t, callback("valid", state, cookie), "/invite/ABCD1234", start.Attempt)
	wantStatus(t, completion(nil, session), http.StatusForbidden)
	wantStatus(t, completion(cookie), http.StatusUnauthorized)
	wantStatus(t, completion(nil), http.StatusUnauthorized)
	wantStatus(t, completion(cookie, keys.SignSessionToken(t, jwt.MapClaims{"sub": "other-user"})), http.StatusForbidden)
	for _, claims := range []jwt.MapClaims{
		{"azp": "https://other.example"}, {"azp": nil}, {"iss": "https://other.example"}, {"exp": nil}, {"exp": time.Now().Add(-time.Second).Unix()},
	} {
		claims["sub"] = registrationSubject
		wantStatus(t, completion(cookie, keys.SignSessionToken(t, claims)), http.StatusUnauthorized)
	}
	retrieved := completion(cookie, session)
	var result struct {
		Attempt, Confirmation string
		ExpiresAt             int64 `json:"expires_at"`
	}
	if retrieved.Code != http.StatusOK || json.Unmarshal(retrieved.Body.Bytes(), &result) != nil ||
		result.Attempt != start.Attempt || result.Confirmation == "" || result.ExpiresAt != start.ExpiresAt ||
		retrieved.Header().Get("Cache-Control") != "no-store" || completion(cookie, session).Body.String() != retrieved.Body.String() {
		t.Fatalf("invalid or unstable completion, status %d", retrieved.Code)
	}
	t.Run("website audience policy", func(t *testing.T) {
		cfg.OIDC.Audience = "website-audience"
		defer func() { cfg.OIDC.Audience = "" }()
		guarded := setupRouterWithRecordingIndex(db, cfg, metrics.New(), nil, nil, nil, nil, nil, nil, idp.Client())
		for _, tc := range []struct {
			audience any
			status   int
		}{{nil, 401}, {"clerk-client", 401}, {"website-audience", 200}} {
			token := keys.SignSessionToken(t, jwt.MapClaims{"sub": registrationSubject, "aud": tc.audience})
			wantStatus(t, registrationRelayRequest(guarded, http.MethodGet, clerkReturnPath+"/completion?attempt="+start.Attempt,
				registrationWebsite, cookie, "", token), tc.status)
		}
	})
	confirmed := post("/confirm", `{"attempt":"`+result.Attempt+`","confirmation":"`+result.Confirmation+`","confirm":true}`)
	wantStatus(t, confirmed, http.StatusOK)
	var proof struct{ Evidence string }
	if err := json.Unmarshal(confirmed.Body.Bytes(), &proof); err != nil || proof.Evidence == "" {
		t.Fatal("missing registration evidence")
	}
	deletionCount(t, db, "SELECT count(*) FROM users", 0)
	deletionCount(t, db, "SELECT count(*) FROM trial_grants", 0)
	wantStatus(t, post("", `{"provider":"clerk","evidence":"`+proof.Evidence+`"}`), http.StatusOK)
	deletionCount(t, db, "SELECT count(*) FROM users WHERE email = 'primary@example.test'", 1)
	deletionCount(t, db, "SELECT count(*) FROM trial_grants", 1)
	deletionCount(t, db, "SELECT count(*) FROM registration_attempts WHERE method = ''", 1)
	deletionCount(t, db, "SELECT count(*) FROM users WHERE registration_method IS NULL", 1)
	legacy := keys.SignSessionToken(t, jwt.MapClaims{"sub": "legacy-user", "email": "legacy@example.test"})
	legacyMe := registrationRelayRequest(router, http.MethodGet, "/api/me", registrationWebsite, nil, "", legacy)
	wantStatus(t, legacyMe, http.StatusOK)
	if strings.Contains(legacyMe.Body.String(), "registrationMethod") {
		t.Fatalf("compatibility sign-in returned a registration method: %s", legacyMe.Body)
	}
	deletionCount(t, db, "SELECT count(*) FROM users", 2)
	deletionCount(t, db, "SELECT count(*) FROM users WHERE registration_method IS NULL", 2)
	var accounts []struct {
		ID, AuthSubject, Email string
	}
	if err := db.Raw("SELECT id, auth_subject, email FROM users").Scan(&accounts).Error; err != nil || len(accounts) != 2 {
		t.Fatalf("accounts = %+v, %v", accounts, err)
	}
	api := httptest.NewServer(router)
	t.Cleanup(api.Close)
	adminToken := keys.SignSessionToken(t, jwt.MapClaims{"sub": adminSub, "email": "admin@example.test"})
	for _, account := range accounts {
		token := keys.SignSessionToken(t, jwt.MapClaims{"sub": account.AuthSubject, "email": account.Email})
		assertRegistrationMethodVisible(t, api.URL, adminToken, token, account.ID, "")
	}

	for _, tc := range []struct{ name, body, path string }{
		{"default return", `{"provider":"clerk","app":"web"}`, "/sign-up"},
		{"extension return", `{"provider":"clerk","app":"web","return_to":"/extension/connected"}`, "/extension/connected"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			start, state, cookie := startAttempt(t, tc.body)
			wantRedirect(t, callback("valid", state, cookie), tc.path, start.Attempt)
		})
	}

	for _, path := range []string{
		"/account",
		"https://other.example/sign-up",
		"//other.example/sign-up",
		"/sign-up?next=/account",
		"/extension/connected#fragment",
		"/invite/ABCD1234/extra",
		"/invite/ABCD%2F1234",
	} {
		t.Run("invalid return "+path, func(t *testing.T) {
			res := post("/start", `{"provider":"clerk","app":"web","return_to":`+strconv.Quote(path)+`}`)
			var failure struct {
				Code string `json:"code"`
			}
			if res.Code != http.StatusBadRequest || json.Unmarshal(res.Body.Bytes(), &failure) != nil || failure.Code != "invalid_request" {
				t.Fatalf("start = %d %s, want 400 invalid_request", res.Code, res.Body)
			}
			if res.Header().Get("Location") != "" || len(res.Result().Cookies()) != 0 {
				t.Fatal("rejected start issued a redirect or a browser binding cookie")
			}
		})
	}
}

func TestClerkRegistrationRejectsIncompatibleConfig(t *testing.T) {
	keys := clerktest.NewEnv(t)
	for _, name := range []string{"missing secret", "website origin not allowed", "OIDC audience reused", "unsupported signing algorithm"} {
		t.Run(name, func(t *testing.T) {
			cfg := clerkRegistrationConfig(keys)
			switch name {
			case "missing secret":
				cfg.Account.ClerkRegistration.ClientSecret = ""
			case "website origin not allowed":
				cfg.Clerk.AuthorizedParties = []string{"https://other.example"}
			case "OIDC audience reused":
				cfg.OIDC.Audience = cfg.Account.ClerkRegistration.ClientID
			case "unsupported signing algorithm":
				cfg.OIDC.AllowedSigningAlgorithms = []string{"ES384"}
			}
			db := sqlitextest.Open(t)
			router := setupRouterWithClients(db, cfg, metrics.New(), nil, nil)
			res := registrationRelayRequest(router, http.MethodPost, registrationPath+"/start", registrationWebsite, nil, `{"provider":"clerk","app":"web"}`)
			if res.Code != http.StatusForbidden || len(res.Result().Cookies()) != 0 {
				t.Fatalf("start with incompatible config = %d", res.Code)
			}
			deletionCount(t, db, "SELECT count(*) FROM registration_attempts", 0)
		})
	}
}
