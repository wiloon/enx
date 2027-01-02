package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	accountadapters "enx-api/account/adapters"
	"enx-api/account/adapters/adapterstest"
	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/utils/sqlitex"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

func TestLogtoManagementRevokeSessionsEndToEnd(t *testing.T) {
	previousDB := sqlitex.DB
	t.Cleanup(func() { sqlitex.DB = previousDB })
	gin.SetMode(gin.TestMode)

	issuer := clerktest.NewES384Issuer(t)
	issuerClock := time.Now().UTC().Add(10 * time.Minute).Truncate(time.Second)
	mgmt := &adapterstest.FakeLogtoManagement{Clock: issuerClock}
	mgmtSrv := mgmt.Start(t)

	issuerURL := mgmtSrv.URL + "/oidc"
	cfg := config.Default()
	cfg.Enx.DevMode = true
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
		mgmt.ResetCalls()
		mgmt.Sessions = []string{"s1", "s2"}
		mgmt.Grants = []string{"g-orphan"}

		duringCleanup := mgmt.Clock.Add(2 * time.Second).Unix()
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
		if got := strings.Join(mgmt.SnapshotCalls(), ","); got != wantCalls {
			t.Fatalf("calls = %s\nwant    %s", got, wantCalls)
		}

		cutoff := mgmt.LastDate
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
		mgmt.ResetCalls()
		mgmt.Sessions = nil
		mgmt.Grants = nil

		code, body := doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", adminTok)
		if code != http.StatusOK || body["success"] != true {
			t.Fatalf("empty revoke-sessions: %d %+v", code, body)
		}
		cutoff := mgmt.LastDate
		if code, _ := doJSON(t, http.MethodGet, ts.URL+"/api/me", signAt("victim-sub", "oWeChat_Victim1", cutoff)); code != http.StatusUnauthorized {
			t.Fatalf("token at empty-list cutoff: %d, want 401", code)
		}
		if code, _ := doJSON(t, http.MethodGet, ts.URL+"/api/me", signAt("victim-sub", "oWeChat_Victim1", cutoff+1)); code != http.StatusOK {
			t.Fatalf("token after empty-list cutoff: %d, want 200", code)
		}
	})

	t.Run("failures report error without advancing cutoff and partial-failure retry completes", func(t *testing.T) {
		resetFake := func() {
			mgmt.TokenStatus = 0
			mgmt.FailOn = ""
			mgmt.LastHeaders = nil
			mgmt.HeadersOn = nil
			mgmt.StatusOn = nil
			mgmt.BodyOn = nil
			mgmt.OmitDate = false
			mgmt.Sessions = nil
			mgmt.Grants = nil
		}
		storedCutoff := func(t *testing.T) int64 {
			t.Helper()
			u, ok, err := accountadapters.NewUsers(app.DB()).Get(context.Background(), victimID)
			if err != nil || !ok || u.TokensRevokedAt == nil {
				t.Fatalf("load stored cutoff: ok=%v err=%v user=%+v", ok, err, u)
			}
			return *u.TokensRevokedAt
		}

		for name, setup := range map[string]func(){
			"token refused": func() {
				mgmt.TokenStatus = http.StatusUnauthorized
			},
			"cached response": func() {
				mgmt.LastHeaders = http.Header{"Age": {"12"}}
			},
			"cached grant list": func() {
				mgmt.Grants = []string{"g1"}
				mgmt.HeadersOn = map[string]http.Header{"GET /api/users/victim-sub/grants": {"Age": {"5"}}}
			},
			"missing Date": func() {
				mgmt.OmitDate = true
			},
			"malformed empty list": func() {
				mgmt.BodyOn = map[string]string{"GET /api/users/victim-sub/sessions": `{}`}
			},
			"unconfirmed 202 delete": func() {
				mgmt.Grants = []string{"g1"}
				mgmt.StatusOn = map[string]int{"DELETE /api/users/victim-sub/grants/g1": http.StatusAccepted}
			},
		} {
			t.Run(name, func(t *testing.T) {
				resetFake()
				before := storedCutoff(t)
				setup()
				code, body := doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", adminTok)
				if code != http.StatusInternalServerError || body["success"] != false {
					t.Fatalf("%s: %d %+v, want 500 failure", name, code, body)
				}
				if after := storedCutoff(t); after != before {
					t.Fatalf("%s: cutoff advanced from %d to %d on failed cleanup", name, before, after)
				}
			})
		}

		// Partial failure deletes the first session, fails on the second without
		// storing a cutoff, and a direct retry cleans up the remaining session and
		// grant and stores the new cutoff.
		t.Run("partial failure retains first delete and retry removes remainder", func(t *testing.T) {
			resetFake()
			before := storedCutoff(t)
			mgmt.Sessions = []string{"s1", "s2"}
			mgmt.Grants = []string{"g1"}
			mgmt.FailOn = "DELETE /api/users/victim-sub/sessions/s2"

			code, body := doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", adminTok)
			if code != http.StatusInternalServerError || body["success"] != false {
				t.Fatalf("partial failure: %d %+v, want 500 failure", code, body)
			}
			if got := strings.Join(mgmt.RemainingSessions(), ","); got != "s2" {
				t.Fatalf("remaining sessions after partial failure = %q, want s2", got)
			}
			if got := strings.Join(mgmt.RemainingGrants(), ","); got != "g1" {
				t.Fatalf("remaining grants after partial failure = %q, want g1", got)
			}
			if after := storedCutoff(t); after != before {
				t.Fatalf("cutoff advanced from %d to %d on partial failure", before, after)
			}

			mgmt.FailOn = ""
			mgmt.ResetCalls()
			code, body = doJSON(t, http.MethodPost, ts.URL+"/api/admin/users/"+victimID+"/revoke-sessions", adminTok)
			if code != http.StatusOK || body["success"] != true {
				t.Fatalf("retry after partial failure: %d %+v, want 200", code, body)
			}
			wantRetryCalls := strings.Join([]string{
				"POST /oidc/token",
				"GET /api/users/victim-sub/sessions",
				"DELETE /api/users/victim-sub/sessions/s2",
				"GET /api/users/victim-sub/grants",
				"DELETE /api/users/victim-sub/grants/g1",
			}, ",")
			if got := strings.Join(mgmt.SnapshotCalls(), ","); got != wantRetryCalls {
				t.Fatalf("retry calls = %s\nwant          %s", got, wantRetryCalls)
			}
			if len(mgmt.RemainingSessions()) != 0 || len(mgmt.RemainingGrants()) != 0 {
				t.Fatalf("expected all sessions and grants removed, left sessions=%v grants=%v", mgmt.RemainingSessions(), mgmt.RemainingGrants())
			}
			if after := storedCutoff(t); after != mgmt.LastDate || after <= before {
				t.Fatalf("stored cutoff after retry = %d, want %d (> %d)", after, mgmt.LastDate, before)
			}
		})

		// Cutoff persistence failure also fails the route.
		resetFake()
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
		if after := storedCutoff(t); after != mgmt.LastDate {
			t.Fatalf("stored cutoff = %d, want %d", after, mgmt.LastDate)
		}
	})

	t.Run("non-admin and unavailable lifecycle actions cause no Logto call or local write", func(t *testing.T) {
		mgmt.ResetCalls()
		freshVictimTok := signAt("victim-sub", "oWeChat_Victim1", mgmt.LastDate+10)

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

		if calls := mgmt.SnapshotCalls(); len(calls) != 0 {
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
