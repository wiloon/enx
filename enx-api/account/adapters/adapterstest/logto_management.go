package adapterstest

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

// FormatRequestCall formats an HTTP request as "METHOD /escaped/path[?query]"
// for test call-log assertions.
func FormatRequestCall(r *http.Request) string {
	call := r.Method + " " + r.URL.EscapedPath()
	if r.URL.RawQuery != "" {
		call += "?" + r.URL.RawQuery
	}
	return call
}

// FakeLogtoManagement stands in for Logto's OIDC token endpoint and Management
// API session/grant cleanup routes in tests.
type FakeLogtoManagement struct {
	mu          sync.Mutex
	calls       []string
	TokenStatus int
	TokenBody   string
	Sessions    []string
	Grants      []string
	FailOn      string // e.g. "DELETE /api/users/u1/sessions/s2"
	Clock       time.Time
	LastHeaders http.Header
	OmitDate    bool
	BadDate     string
	LastDate    int64
}

func (f *FakeLogtoManagement) ResetCalls() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = nil
}

func (f *FakeLogtoManagement) SnapshotCalls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, len(f.calls))
	copy(out, f.calls)
	return out
}

func (f *FakeLogtoManagement) Start(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(f.Handler())
	t.Cleanup(srv.Close)
	return srv
}

func (f *FakeLogtoManagement) Handler() http.Handler {
	if f.Clock.IsZero() {
		f.Clock = time.Now().UTC().Add(10 * time.Minute).Truncate(time.Second)
	}
	mux := http.NewServeMux()
	record := func(r *http.Request) string {
		call := FormatRequestCall(r)
		f.calls = append(f.calls, call)
		return call
	}
	mux.HandleFunc("POST /oidc/token", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		record(r)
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
		if f.TokenStatus != 0 {
			w.WriteHeader(f.TokenStatus)
			if f.TokenBody != "" {
				_, _ = w.Write([]byte(f.TokenBody))
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if f.TokenBody != "" {
			_, _ = w.Write([]byte(f.TokenBody))
			return
		}
		_, _ = w.Write([]byte(`{"access_token":"mgmt-tok","token_type":"Bearer","expires_in":3600,"scope":"read:users update:users"}`))
	})

	apiGuard := func(w http.ResponseWriter, r *http.Request) bool {
		call := record(r)
		if r.Header.Get("Authorization") != "Bearer mgmt-tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return false
		}
		if f.FailOn == call {
			w.WriteHeader(http.StatusInternalServerError)
			return false
		}
		f.Clock = f.Clock.Add(time.Second)
		f.LastDate = f.Clock.Unix()
		if f.OmitDate {
			w.Header()["Date"] = nil
		} else if f.BadDate != "" {
			w.Header().Set("Date", f.BadDate)
		} else {
			w.Header().Set("Date", f.Clock.UTC().Format(http.TimeFormat))
		}
		for k, vals := range f.LastHeaders {
			for _, v := range vals {
				w.Header().Add(k, v)
			}
		}
		return true
	}

	writeGuardedJSON := func(w http.ResponseWriter, r *http.Request, payload func() any) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if !apiGuard(w, r) {
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(payload())
	}

	handleDelete := func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if apiGuard(w, r) {
			w.WriteHeader(http.StatusNoContent)
		}
	}

	mux.HandleFunc("GET /api/users/{sub}/sessions", func(w http.ResponseWriter, r *http.Request) {
		writeGuardedJSON(w, r, func() any {
			items := make([]map[string]any, 0, len(f.Sessions))
			for _, sid := range f.Sessions {
				items = append(items, map[string]any{"payload": map[string]string{"uid": sid}})
			}
			return map[string]any{"sessions": items}
		})
	})
	mux.HandleFunc("DELETE /api/users/{sub}/sessions/{sid}", handleDelete)
	mux.HandleFunc("GET /api/users/{sub}/grants", func(w http.ResponseWriter, r *http.Request) {
		writeGuardedJSON(w, r, func() any {
			items := make([]map[string]string, 0, len(f.Grants))
			for _, gid := range f.Grants {
				items = append(items, map[string]string{"id": gid})
			}
			return map[string]any{"grants": items}
		})
	})
	mux.HandleFunc("DELETE /api/users/{sub}/grants/{gid}", handleDelete)

	return mux
}
