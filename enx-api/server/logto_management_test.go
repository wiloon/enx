package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	accountadapters "enx-api/account/adapters"
	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/utils/sqlitex"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

type fakeLogtoManagementAPI struct {
	mu          sync.Mutex
	calls       []string
	sessions    []string
	grants      []string
	clock       time.Time
	tokenStatus int
	failOn      string
	omitDate    bool
	cacheHeader bool
	lastDate    int64
}

func (f *fakeLogtoManagementAPI) resetCalls() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = nil
}

func (f *fakeLogtoManagementAPI) snapshotCalls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, len(f.calls))
	copy(out, f.calls)
	return out
}

func (f *fakeLogtoManagementAPI) handler() http.Handler {
	mux := http.NewServeMux()
	record := func(r *http.Request) string {
		entry := r.Method + " " + r.URL.EscapedPath()
		if r.URL.RawQuery != "" {
			entry += "?" + r.URL.RawQuery
		}
		f.calls = append(f.calls, entry)
		return entry
	}
	mux.HandleFunc("POST /oidc/token", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		record(r)
		id, sec, ok := r.BasicAuth()
		if !ok || id != "m2m-id" || sec != "m2m-secret" || r.ParseForm() != nil ||
			r.PostForm.Get("grant_type") != "client_credentials" ||
			r.PostForm.Get("resource") != "https://default.logto.app/api" ||
			r.PostForm.Get("scope") != "read:users update:users" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if f.tokenStatus != 0 {
			w.WriteHeader(f.tokenStatus)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"access_token":"mgmt-token","token_type":"Bearer","expires_in":3600}`))
	})
	apiGuard := func(w http.ResponseWriter, r *http.Request) bool {
		entry := record(r)
		if r.Header.Get("Authorization") != "Bearer mgmt-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return false
		}
		if f.failOn == entry {
			w.WriteHeader(http.StatusInternalServerError)
			return false
		}
		f.clock = f.clock.Add(time.Second)
		f.lastDate = f.clock.Unix()
		if f.omitDate {
			w.Header()["Date"] = nil
		} else {
			w.Header().Set("Date", f.clock.UTC().Format(http.TimeFormat))
		}
		if f.cacheHeader {
			w.Header().Set("Age", "12")
		}
		return true
	}
	mux.HandleFunc("GET /api/users/{sub}/sessions", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if !apiGuard(w, r) {
			return
		}
		list := make([]map[string]any, 0, len(f.sessions))
		for _, sid := range f.sessions {
			list = append(list, map[string]any{"payload": map[string]string{"uid": sid}})
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"sessions": list})
	})
	mux.HandleFunc("DELETE /api/users/{sub}/sessions/{sid}", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if apiGuard(w, r) {
			w.WriteHeader(http.StatusNoContent)
		}
	})
	mux.HandleFunc("GET /api/users/{sub}/grants", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if !apiGuard(w, r) {
			return
		}
		list := make([]map[string]string, 0, len(f.grants))
		for _, gid := range f.grants {
			list = append(list, map[string]string{"id": gid})
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"grants": list})
	})
	mux.HandleFunc("DELETE /api/users/{sub}/grants/{gid}", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if apiGuard(w, r) {
			w.WriteHeader(http.StatusNoContent)
		}
	})
	return mux
}

func TestLogtoManagementRevokeSessionsEndToEnd(t *testing.T) {
	previousDB := sqlitex.DB
	t.Cleanup(func() { sqlitex.DB = previousDB })
	gin.SetMode(gin.TestMode)

	issuer := clerktest.NewES384Issuer(t)
	issuerClock := time.Now().UTC().Add(10 * time.Minute).Truncate(time.Second)
	mgmt := &fakeLogtoManagementAPI{clock: issuerClock}
	mgmtSrv := httptest.NewServer(mgmt.handler())
	t.Cleanup(mgmtSrv.Close)

	issuerURL := mgmtSrv.URL + "/oidc"
	cfg := config.Default()
	cfg.DB.Path = filepath.Join(t.TempDir(), "logto-mgmt.db")
	cfg.Log.Level = "error"
	cfg.AuthProvider = "logto"
	cfg.Account.EmailHMACKey = "test-hmac"
	cfg.OIDC.Issuer = issuerURL
	cfg.OIDC.JWKSURL = issuer.JWKSURL
	cfg.OIDC.Audience = "https://api.example"
	cfg.OIDC.AllowedSigningAlgorithms = []string{"ES384"}
	cfg.OIDC.AuthorizedParties = []string{"app-id"}
	cfg.OIDC.AuthorizedPartyClaim = "client_id"
	cfg.Admin.AuthSubjects = []string{adminSub}
	cfg.LogtoManagement = config.LogtoManagement{
		ClientID:     "m2m-id",
		ClientSecret: "m2m-secret",
		Resource:     "https://default.logto.app/api",
	}
	if err := cfg.Validate(); err != nil {
		t.Fatalf("cfg.Validate: %v", err)
	}

	app, err := Initialize(context.Background(), cfg, metrics.New(), nil)
	if err != nil {
		t.Fatalf("Initialize: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := app.DB().DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	ts := httptest.NewServer(app.Handler())
	t.Cleanup(ts.Close)

	signAt := func(sub, unionID string, iat int64) string {
		return issuer.Sign(t, jwt.MapClaims{
			"iss":            issuerURL,
			"sub":            sub,
			"aud":            "https://api.example",
			"client_id":      "app-id",
			"email":          sub + "@example.com",
			"wechat_unionid": unionID,
			"iat":            iat,
			"exp":            iat + 3600,
		})
	}

	victimTok := signAt("victim-sub", "oWeChat_Victim1", issuerClock.Unix())
	code, victimBody := doJSON(t, http.MethodGet, ts.URL+"/api/me", victimTok)
	if code != http.StatusOK {
		t.Fatalf("provision victim: %d %+v", code, victimBody)
	}
	victimID := victimBody["id"].(string)

	adminTok := signAt(adminSub, "oWeChat_Admin1", issuerClock.Unix())
	code, adminBody := doJSON(t, http.MethodGet, ts.URL+"/api/me", adminTok)
	if code != http.StatusOK {
		t.Fatalf("provision admin: %d %+v", code, adminBody)
	}
	adminID := adminBody["id"].(string)

	t.Run("revokes sessions then grants and enforces issuer-clock cutoff", func(t *testing.T) {
		mgmt.resetCalls()
		mgmt.sessions = []string{"s1", "s2"}
		mgmt.grants = []string{"g-orphan"}

		duringCleanup := mgmt.clock.Add(2 * time.Second).Unix()
		code, body := doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", adminTok)
		if code != http.StatusOK || body["success"] != true {
			t.Fatalf("revoke-sessions: %d %+v", code, body)
		}

		wantCalls := strings.Join([]string{
			"POST /oidc/token",
			"GET /api/users/victim-sub/sessions",
			"DELETE /api/users/victim-sub/sessions/s1",
			"DELETE /api/users/victim-sub/sessions/s2",
			"GET /api/users/victim-sub/grants",
			"DELETE /api/users/victim-sub/grants/g-orphan",
		}, ",")
		if got := strings.Join(mgmt.snapshotCalls(), ","); got != wantCalls {
			t.Fatalf("calls = %s\nwant    %s", got, wantCalls)
		}

		cutoff := mgmt.lastDate
		if code, _ := doJSON(t, http.MethodGet, ts.URL+"/api/me", signAt("victim-sub", "oWeChat_Victim1", duringCleanup)); code != http.StatusUnauthorized {
			t.Fatalf("token issued during cleanup: %d, want 401", code)
		}
		if code, _ := doJSON(t, http.MethodGet, ts.URL+"/api/me", signAt("victim-sub", "oWeChat_Victim1", cutoff)); code != http.StatusUnauthorized {
			t.Fatalf("token issued at cutoff: %d, want 401", code)
		}
		code, me := doJSON(t, http.MethodGet, ts.URL+"/api/me", signAt("victim-sub", "oWeChat_Victim1", cutoff+1))
		if code != http.StatusOK || me["status"] != "active" || me["id"] != victimID {
			t.Fatalf("token issued after cutoff: %d %+v, want 200 active", code, me)
		}
	})

	t.Run("empty session and grant lists still store a cutoff", func(t *testing.T) {
		mgmt.resetCalls()
		mgmt.sessions = nil
		mgmt.grants = nil

		code, body := doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", adminTok)
		if code != http.StatusOK || body["success"] != true {
			t.Fatalf("empty revoke-sessions: %d %+v", code, body)
		}
		cutoff := mgmt.lastDate
		if code, _ := doJSON(t, http.MethodGet, ts.URL+"/api/me", signAt("victim-sub", "oWeChat_Victim1", cutoff)); code != http.StatusUnauthorized {
			t.Fatalf("token at empty-list cutoff: %d, want 401", code)
		}
		if code, _ := doJSON(t, http.MethodGet, ts.URL+"/api/me", signAt("victim-sub", "oWeChat_Victim1", cutoff+1)); code != http.StatusOK {
			t.Fatalf("token after empty-list cutoff: %d, want 200", code)
		}
	})

	t.Run("failures report error and retry completes", func(t *testing.T) {
		for name, setup := range map[string]func(){
			"token refused":   func() { mgmt.tokenStatus = http.StatusUnauthorized },
			"partial failure": func() { mgmt.sessions = []string{"s1", "s2"}; mgmt.failOn = "DELETE /api/users/victim-sub/sessions/s2" },
			"cached response": func() { mgmt.cacheHeader = true },
			"missing Date":    func() { mgmt.omitDate = true },
		} {
			t.Run(name, func(t *testing.T) {
				mgmt.tokenStatus = 0
				mgmt.failOn = ""
				mgmt.cacheHeader = false
				mgmt.omitDate = false
				mgmt.sessions = nil
				mgmt.grants = nil
				setup()
				code, body := doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", adminTok)
				if code != http.StatusInternalServerError || body["success"] != false {
					t.Fatalf("%s: %d %+v, want 500 failure", name, code, body)
				}
			})
		}

		// Cutoff persistence failure also fails the route.
		mgmt.tokenStatus = 0
		mgmt.failOn = ""
		mgmt.cacheHeader = false
		mgmt.omitDate = false
		var failOnce atomic.Bool
		failOnce.Store(true)
		if err := app.DB().Callback().Raw().Before("gorm:raw").Register("test:fail_cutoff_store", func(tx *gorm.DB) {
			if strings.Contains(tx.Statement.SQL.String(), "tokens_revoked_at") && failOnce.CompareAndSwap(true, false) {
				_ = tx.AddError(errors.New("cutoff write failed"))
			}
		}); err != nil {
			t.Fatal(err)
		}
		code, body := doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", adminTok)
		if code != http.StatusInternalServerError || body["success"] != false {
			t.Fatalf("cutoff store failure: %d %+v, want 500 failure", code, body)
		}

		// Repeating the request completes cleanly and stores the new cutoff.
		code, body = doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", adminTok)
		if code != http.StatusOK || body["success"] != true {
			t.Fatalf("retry revoke-sessions: %d %+v, want 200", code, body)
		}
		stored, ok, err := accountadapters.NewUsers(app.DB()).Get(context.Background(), victimID)
		if err != nil || !ok || stored.TokensRevokedAt == nil || *stored.TokensRevokedAt != mgmt.lastDate {
			t.Fatalf("stored cutoff = %+v, want %d", stored.TokensRevokedAt, mgmt.lastDate)
		}
	})

	t.Run("non-admin and unavailable lifecycle actions cause no Logto call or local write", func(t *testing.T) {
		mgmt.resetCalls()
		freshVictimTok := signAt("victim-sub", "oWeChat_Victim1", mgmt.lastDate+10)

		// Non-admin caller gets 403 and causes no Logto call.
		if code, _ := doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", freshVictimTok); code != http.StatusForbidden {
			t.Fatalf("non-admin revoke: %d, want 403", code)
		}

		// Own deletion, admin deletion (including admin target), disable and restore all return not_configured.
		code, body := doJSONBody(t, http.MethodDelete, ts.URL+"/api/me", freshVictimTok, map[string]string{"confirmation": "DELETE"})
		if code != http.StatusServiceUnavailable || body["code"] != "not_configured" {
			t.Fatalf("own delete: %d %+v, want 503 not_configured", code, body)
		}
		for _, req := range []struct {
			name, method, path string
		}{
			{"admin delete user", http.MethodDelete, "/api/admin/users/" + victimID},
			{"admin delete admin", http.MethodDelete, "/api/admin/users/" + adminID},
			{"disable", http.MethodPost, "/api/admin/users/" + victimID + "/disable"},
			{"enable", http.MethodPost, "/api/admin/users/" + victimID + "/enable"},
		} {
			code, body := doJSON(t, req.method, ts.URL+req.path, adminTok)
			if code != http.StatusServiceUnavailable || body["code"] != "not_configured" {
				t.Fatalf("%s: %d %+v, want 503 not_configured", req.name, code, body)
			}
		}

		if calls := mgmt.snapshotCalls(); len(calls) != 0 {
			t.Fatalf("unavailable/unauthorized actions called Logto: %v", calls)
		}
		var userCount int64
		if err := app.DB().Model(&sqlitex.User{}).Where("id IN ?", []string{victimID, adminID}).Count(&userCount).Error; err != nil || userCount != 2 {
			t.Fatalf("users count = %d, err = %v; want both users intact", userCount, err)
		}
		stored, ok, err := accountadapters.NewUsers(app.DB()).Get(context.Background(), victimID)
		if err != nil || !ok || stored.Status != "active" {
			t.Fatalf("victim status after unavailable actions = %q (ok=%v err=%v), want active", stored.Status, ok, err)
		}
	})
}
