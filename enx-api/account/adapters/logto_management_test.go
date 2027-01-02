package adapters

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/account/adapters/adapterstest"
	"enx-api/config"
)

func serveLogtoManagement(t *testing.T, f *adapterstest.FakeLogtoManagement) *LogtoManagement {
	t.Helper()
	srv := f.Start(t)

	client, err := NewLogtoManagement(srv.URL+"/oidc", config.LogtoManagement{
		ClientID:     "m2m-id",
		ClientSecret: "m2m-secret",
		Resource:     "https://default.logto.app/api",
	}, true)
	if err != nil {
		t.Fatalf("NewLogtoManagement: %v", err)
	}
	client.HTTP = srv.Client()
	return client
}

func TestLogtoManagementRevokeOrderAndIssuerClockCutoff(t *testing.T) {
	baseClock := time.Now().UTC().Add(15 * time.Minute).Truncate(time.Second)
	f := &adapterstest.FakeLogtoManagement{
		Sessions: []string{"s1", "s2"},
		Grants:   []string{"g1"},
		Clock:    baseClock,
	}
	c := serveLogtoManagement(t, f)

	cutoff, err := c.RevokeSessionsWithCutoff(context.Background(), "u1")
	if err != nil {
		t.Fatalf("RevokeSessionsWithCutoff: %v", err)
	}

	wantCalls := strings.Join([]string{
		"POST /oidc/token",
		"GET /api/users/u1/sessions",
		"DELETE /api/users/u1/sessions/s1",
		"DELETE /api/users/u1/sessions/s2",
		"GET /api/users/u1/grants",
		"DELETE /api/users/u1/grants/g1",
	}, ",")
	if got := strings.Join(f.SnapshotCalls(), ","); got != wantCalls {
		t.Fatalf("calls = %s\nwant    %s", got, wantCalls)
	}
	// 5 management API calls after baseClock, each advancing 1s.
	if want := baseClock.Add(5 * time.Second).Unix(); cutoff != want {
		t.Fatalf("cutoff = %d, want %d (last answer's issuer Date)", cutoff, want)
	}
	for _, call := range []string{"GET /api/users/u1/sessions", "GET /api/users/u1/grants"} {
		hdr := f.SnapshotRequestHeaders(call)
		cc := hdr.Get("Cache-Control")
		if !strings.Contains(cc, "no-cache") || !strings.Contains(cc, "no-store") || hdr.Get("Pragma") != "no-cache" {
			t.Fatalf("%s request headers = Cache-Control:%q Pragma:%q, want no-cache/no-store revalidation", call, cc, hdr.Get("Pragma"))
		}
	}
}

func TestLogtoManagementEmptyListsStillReturnCutoff(t *testing.T) {
	baseClock := time.Now().UTC().Add(10 * time.Minute).Truncate(time.Second)
	f := &adapterstest.FakeLogtoManagement{Clock: baseClock}
	c := serveLogtoManagement(t, f)

	cutoff, err := c.RevokeSessionsWithCutoff(context.Background(), "u-empty")
	if err != nil {
		t.Fatalf("RevokeSessionsWithCutoff: %v", err)
	}
	wantCalls := "POST /oidc/token,GET /api/users/u-empty/sessions,GET /api/users/u-empty/grants"
	if got := strings.Join(f.SnapshotCalls(), ","); got != wantCalls {
		t.Fatalf("calls = %s, want %s", got, wantCalls)
	}
	if want := baseClock.Add(2 * time.Second).Unix(); cutoff != want {
		t.Fatalf("cutoff = %d, want %d", cutoff, want)
	}
}

func TestLogtoManagementFailures(t *testing.T) {
	t.Run("token refused", func(t *testing.T) {
		f := &adapterstest.FakeLogtoManagement{TokenStatus: http.StatusUnauthorized}
		if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error when token exchange is refused")
		}
	})

	t.Run("empty access token", func(t *testing.T) {
		f := &adapterstest.FakeLogtoManagement{TokenBody: `{"access_token":""}`}
		if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error on empty access_token")
		}
	})

	t.Run("partial session failure stops before grants", func(t *testing.T) {
		f := &adapterstest.FakeLogtoManagement{
			Sessions: []string{"s1", "s2"},
			Grants:   []string{"g1"},
			FailOn:   "DELETE /api/users/u1/sessions/s2",
		}
		if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error on partial session revoke failure")
		}
		calls := f.SnapshotCalls()
		for _, call := range calls {
			if strings.Contains(call, "/grants") {
				t.Fatalf("must not list grants after session delete failure: %v", calls)
			}
		}
	})

	t.Run("missing Date header", func(t *testing.T) {
		f := &adapterstest.FakeLogtoManagement{OmitDate: true}
		if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error when Date header is missing")
		}
	})

	t.Run("malformed Date header", func(t *testing.T) {
		f := &adapterstest.FakeLogtoManagement{BadDate: "not-a-date"}
		if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error when Date header is malformed")
		}
	})

	for name, hdr := range map[string]http.Header{
		"Age":          {"Age": {"5"}},
		"Via":          {"Via": {"1.1 proxy"}},
		"X-Cache HIT":  {"X-Cache": {"HIT from edge"}},
		"CF-Cache HIT": {"CF-Cache-Status": {"HIT"}},
		"Cache-Status": {"Cache-Status": {"cdn; hit"}},
		"Warning 110":  {"Warning": {`110 - "Response is Stale"`}},
	} {
		t.Run("cached_or_proxied/"+name, func(t *testing.T) {
			f := &adapterstest.FakeLogtoManagement{LastHeaders: hdr}
			if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
				t.Fatalf("expected error for header %v", hdr)
			}
		})
	}

	t.Run("cached session list fails even when final DELETE would be fresh", func(t *testing.T) {
		f := &adapterstest.FakeLogtoManagement{
			Sessions:  []string{"s1"},
			Grants:    []string{"g1"},
			HeadersOn: map[string]http.Header{"GET /api/users/u1/sessions": {"Age": {"10"}}},
		}
		if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error when session list response is cached")
		}
		if got := strings.Join(f.SnapshotCalls(), ","); got != "POST /oidc/token,GET /api/users/u1/sessions" {
			t.Fatalf("must stop immediately on cached session list, got calls: %s", got)
		}
	})

	t.Run("cached grant list fails even when final DELETE would be fresh", func(t *testing.T) {
		f := &adapterstest.FakeLogtoManagement{
			Grants:    []string{"g1"},
			HeadersOn: map[string]http.Header{"GET /api/users/u1/grants": {"X-Cache": {"HIT"}}},
		}
		if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error when grant list response is cached")
		}
		if got := strings.Join(f.SnapshotCalls(), ","); got != "POST /oidc/token,GET /api/users/u1/sessions,GET /api/users/u1/grants" {
			t.Fatalf("must stop immediately on cached grant list, got calls: %s", got)
		}
	})

	for _, tc := range []struct {
		name string
		call string
		body string
	}{
		{"sessions empty object", "GET /api/users/u1/sessions", `{}`},
		{"sessions null", "GET /api/users/u1/sessions", `null`},
		{"sessions null array", "GET /api/users/u1/sessions", `{"sessions":null}`},
		{"grants empty object", "GET /api/users/u1/grants", `{}`},
		{"grants null", "GET /api/users/u1/grants", `null`},
		{"grants null array", "GET /api/users/u1/grants", `{"grants":null}`},
	} {
		t.Run("malformed_list/"+tc.name, func(t *testing.T) {
			f := &adapterstest.FakeLogtoManagement{BodyOn: map[string]string{tc.call: tc.body}}
			if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
				t.Fatalf("expected error for %s (%s)", tc.name, tc.body)
			}
		})
	}

	for _, tc := range []struct {
		name   string
		call   string
		status int
	}{
		{"sessions 202", "GET /api/users/u1/sessions", http.StatusAccepted},
		{"delete session 202", "DELETE /api/users/u1/sessions/s1", http.StatusAccepted},
		{"delete session 200", "DELETE /api/users/u1/sessions/s1", http.StatusOK},
		{"grants 202", "GET /api/users/u1/grants", http.StatusAccepted},
		{"delete grant 202", "DELETE /api/users/u1/grants/g1", http.StatusAccepted},
	} {
		t.Run("unexpected_status/"+tc.name, func(t *testing.T) {
			f := &adapterstest.FakeLogtoManagement{
				Sessions: []string{"s1"},
				Grants:   []string{"g1"},
				StatusOn: map[string]int{tc.call: tc.status},
			}
			if _, err := serveLogtoManagement(t, f).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
				t.Fatalf("expected error for %s (status %d)", tc.name, tc.status)
			}
		})
	}
}

func TestNewLogtoManagementIssuerValidation(t *testing.T) {
	cfg := config.LogtoManagement{
		ClientID:     "m2m-id",
		ClientSecret: "m2m-secret",
		Resource:     "https://default.logto.app/api",
	}
	for _, tc := range []struct {
		name     string
		issuer   string
		allowDev bool
		wantErr  bool
	}{
		{"https ok", "https://logto.example/oidc", false, false},
		{"trailing empty query", "https://logto.example/oidc?", false, true},
		{"trailing empty fragment", "https://logto.example/oidc#", false, true},
		{"non-loopback http disallowed in dev", "http://logto.example/oidc", true, true},
		{"loopback http disallowed in prod", "http://127.0.0.1:3001/oidc", false, true},
		{"loopback http allowed in dev", "http://127.0.0.1:3001/oidc", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := NewLogtoManagement(tc.issuer, cfg, tc.allowDev)
			if (err != nil) != tc.wantErr {
				t.Fatalf("NewLogtoManagement(%q, %v) err = %v, wantErr = %v", tc.issuer, tc.allowDev, err, tc.wantErr)
			}
		})
	}
}

func TestLogtoManagementCapabilitiesAndUnsupportedActions(t *testing.T) {
	f := &adapterstest.FakeLogtoManagement{}
	c := serveLogtoManagement(t, f)
	caps := c.Capabilities()
	if !caps.RevokeSessions || caps.Delete || caps.Disable || caps.Enable {
		t.Fatalf("unexpected capabilities: %+v", caps)
	}
	for name, err := range map[string]error{
		"delete":  c.DeleteUser(context.Background(), "u1"),
		"disable": c.DisableUser(context.Background(), "u1"),
		"enable":  c.EnableUser(context.Background(), "u1"),
	} {
		if !errors.Is(err, account.ErrNotConfigured) {
			t.Errorf("%s: err = %v, want ErrNotConfigured", name, err)
		}
	}
	if calls := f.SnapshotCalls(); len(calls) != 0 {
		t.Fatalf("unsupported actions must not call Logto: %v", calls)
	}
}
