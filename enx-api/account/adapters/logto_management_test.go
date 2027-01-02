package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/config"
)

type fakeLogtoMgmtServer struct {
	mu          sync.Mutex
	calls       []string
	tokenStatus int
	tokenBody   string
	sessions    []string
	grants      []string
	failOn      string // e.g. "DELETE /api/users/u1/sessions/s2"
	clock       time.Time
	lastHeaders http.Header
	omitDate    bool
	badDate     string
}

func (f *fakeLogtoMgmtServer) serve(t *testing.T) *LogtoManagement {
	t.Helper()
	if f.clock.IsZero() {
		f.clock = time.Now().UTC().Add(10 * time.Minute).Truncate(time.Second)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()

		call := r.Method + " " + r.URL.EscapedPath()
		if r.URL.RawQuery != "" {
			call += "?" + r.URL.RawQuery
		}
		f.calls = append(f.calls, call)

		if r.Method == http.MethodPost && r.URL.Path == "/oidc/token" {
			user, pass, ok := r.BasicAuth()
			if !ok || user != "m2m-id" || pass != "m2m-secret" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			if err := r.ParseForm(); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if r.PostForm.Get("grant_type") != "client_credentials" ||
				r.PostForm.Get("resource") != "https://default.logto.app/api" ||
				r.PostForm.Get("scope") != "read:users update:users" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if f.tokenStatus != 0 {
				w.WriteHeader(f.tokenStatus)
				_, _ = w.Write([]byte(f.tokenBody))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			if f.tokenBody != "" {
				_, _ = w.Write([]byte(f.tokenBody))
				return
			}
			_, _ = w.Write([]byte(`{"access_token":"mgmt-tok","token_type":"Bearer","expires_in":3600,"scope":"read:users update:users"}`))
			return
		}

		if r.Header.Get("Authorization") != "Bearer mgmt-tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if f.failOn == call {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}

		// Advance fake issuer clock by 1 second on each API answer.
		f.clock = f.clock.Add(time.Second)
		if f.omitDate {
			w.Header()["Date"] = nil
		} else if f.badDate != "" {
			w.Header().Set("Date", f.badDate)
		} else {
			w.Header().Set("Date", f.clock.UTC().Format(http.TimeFormat))
		}
		for k, vals := range f.lastHeaders {
			for _, v := range vals {
				w.Header().Add(k, v)
			}
		}

		switch {
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/sessions"):
			type item struct {
				Payload struct {
					UID string `json:"uid"`
				} `json:"payload"`
			}
			items := make([]item, 0, len(f.sessions))
			for _, s := range f.sessions {
				var it item
				it.Payload.UID = s
				items = append(items, it)
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"sessions": items})
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/grants"):
			type item struct {
				ID string `json:"id"`
			}
			items := make([]item, 0, len(f.grants))
			for _, g := range f.grants {
				items = append(items, item{ID: g})
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"grants": items})
		case r.Method == http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)

	client, err := NewLogtoManagement(srv.URL+"/oidc", config.LogtoManagement{
		ClientID:     "m2m-id",
		ClientSecret: "m2m-secret",
		Resource:     "https://default.logto.app/api",
	})
	if err != nil {
		t.Fatalf("NewLogtoManagement: %v", err)
	}
	client.HTTP = srv.Client()
	return client
}

func TestLogtoManagementRevokeOrderAndIssuerClockCutoff(t *testing.T) {
	baseClock := time.Now().UTC().Add(15 * time.Minute).Truncate(time.Second)
	f := &fakeLogtoMgmtServer{
		sessions: []string{"s1", "s2"},
		grants:   []string{"g1"},
		clock:    baseClock,
	}
	c := f.serve(t)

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
	if got := strings.Join(f.calls, ","); got != wantCalls {
		t.Fatalf("calls = %s\nwant    %s", got, wantCalls)
	}
	// 5 management API calls after baseClock, each advancing 1s.
	if want := baseClock.Add(5 * time.Second).Unix(); cutoff != want {
		t.Fatalf("cutoff = %d, want %d (last answer's issuer Date)", cutoff, want)
	}
}

func TestLogtoManagementEmptyListsStillReturnCutoff(t *testing.T) {
	baseClock := time.Now().UTC().Add(10 * time.Minute).Truncate(time.Second)
	f := &fakeLogtoMgmtServer{clock: baseClock}
	c := f.serve(t)

	cutoff, err := c.RevokeSessionsWithCutoff(context.Background(), "u-empty")
	if err != nil {
		t.Fatalf("RevokeSessionsWithCutoff: %v", err)
	}
	wantCalls := "POST /oidc/token,GET /api/users/u-empty/sessions,GET /api/users/u-empty/grants"
	if got := strings.Join(f.calls, ","); got != wantCalls {
		t.Fatalf("calls = %s, want %s", got, wantCalls)
	}
	if want := baseClock.Add(2 * time.Second).Unix(); cutoff != want {
		t.Fatalf("cutoff = %d, want %d", cutoff, want)
	}
}

func TestLogtoManagementFailures(t *testing.T) {
	t.Run("token refused", func(t *testing.T) {
		f := &fakeLogtoMgmtServer{tokenStatus: http.StatusUnauthorized}
		if _, err := f.serve(t).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error when token exchange is refused")
		}
	})

	t.Run("empty access token", func(t *testing.T) {
		f := &fakeLogtoMgmtServer{tokenBody: `{"access_token":""}`}
		if _, err := f.serve(t).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error on empty access_token")
		}
	})

	t.Run("partial session failure stops before grants", func(t *testing.T) {
		f := &fakeLogtoMgmtServer{
			sessions: []string{"s1", "s2"},
			grants:   []string{"g1"},
			failOn:   "DELETE /api/users/u1/sessions/s2",
		}
		if _, err := f.serve(t).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error on partial session revoke failure")
		}
		for _, call := range f.calls {
			if strings.Contains(call, "/grants") {
				t.Fatalf("must not list grants after session delete failure: %v", f.calls)
			}
		}
	})

	t.Run("missing Date header", func(t *testing.T) {
		f := &fakeLogtoMgmtServer{omitDate: true}
		if _, err := f.serve(t).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error when Date header is missing")
		}
	})

	t.Run("malformed Date header", func(t *testing.T) {
		f := &fakeLogtoMgmtServer{badDate: "not-a-date"}
		if _, err := f.serve(t).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
			t.Fatal("expected error when Date header is malformed")
		}
	})

	for name, hdr := range map[string]http.Header{
		"Age":             {"Age": {"5"}},
		"Via":             {"Via": {"1.1 proxy"}},
		"X-Cache HIT":     {"X-Cache": {"HIT from edge"}},
		"CF-Cache HIT":    {"CF-Cache-Status": {"HIT"}},
		"Cache-Status":    {"Cache-Status": {"cdn; hit"}},
		"Warning 110":     {"Warning": {`110 - "Response is Stale"`}},
	} {
		t.Run("cached_or_proxied/"+name, func(t *testing.T) {
			f := &fakeLogtoMgmtServer{lastHeaders: hdr}
			if _, err := f.serve(t).RevokeSessionsWithCutoff(context.Background(), "u1"); err == nil {
				t.Fatalf("expected error for header %v", hdr)
			}
		})
	}
}

func TestLogtoManagementCapabilitiesAndUnsupportedActions(t *testing.T) {
	f := &fakeLogtoMgmtServer{}
	c := f.serve(t)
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
	if len(f.calls) != 0 {
		t.Fatalf("unsupported actions must not call Logto: %v", f.calls)
	}
}
