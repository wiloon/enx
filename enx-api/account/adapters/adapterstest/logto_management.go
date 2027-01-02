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
	reqHeaders  map[string]http.Header
	TokenStatus int
	TokenBody   string
	Sessions    []string
	Grants      []string
	FailOn      string                 // e.g. "DELETE /api/users/u1/sessions/s2"
	StatusOn    map[string]int         // per-call status override (e.g. 202 Accepted)
	BodyOn      map[string]string      // per-call raw response body override
	HeadersOn   map[string]http.Header // per-call extra response headers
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
	f.reqHeaders = nil
}

func (f *FakeLogtoManagement) snapshot(src *[]string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, len(*src))
	copy(out, *src)
	return out
}

func (f *FakeLogtoManagement) SnapshotCalls() []string     { return f.snapshot(&f.calls) }
func (f *FakeLogtoManagement) RemainingSessions() []string { return f.snapshot(&f.Sessions) }
func (f *FakeLogtoManagement) RemainingGrants() []string   { return f.snapshot(&f.Grants) }

func (f *FakeLogtoManagement) SnapshotRequestHeaders(call string) http.Header {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.reqHeaders == nil {
		return nil
	}
	return f.reqHeaders[call].Clone()
}

func removeItem(items []string, target string) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		if item != target {
			out = append(out, item)
		}
	}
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
		if f.reqHeaders == nil {
			f.reqHeaders = make(map[string]http.Header)
		}
		f.reqHeaders[call] = r.Header.Clone()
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

	apiGuard := func(w http.ResponseWriter, r *http.Request) (string, bool) {
		call := record(r)
		if r.Header.Get("Authorization") != "Bearer mgmt-tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return call, false
		}
		if f.FailOn == call {
			w.WriteHeader(http.StatusInternalServerError)
			return call, false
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
		for k, vals := range f.HeadersOn[call] {
			for _, v := range vals {
				w.Header().Add(k, v)
			}
		}
		return call, true
	}

	writeGuardedJSON := func(w http.ResponseWriter, r *http.Request, payload func() any) {
		f.mu.Lock()
		defer f.mu.Unlock()
		call, ok := apiGuard(w, r)
		if !ok {
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if status, custom := f.StatusOn[call]; custom {
			w.WriteHeader(status)
		}
		if raw, custom := f.BodyOn[call]; custom {
			_, _ = w.Write([]byte(raw))
			return
		}
		_ = json.NewEncoder(w).Encode(payload())
	}

	handleDelete := func(w http.ResponseWriter, r *http.Request, onDeleted func()) {
		f.mu.Lock()
		defer f.mu.Unlock()
		call, ok := apiGuard(w, r)
		if !ok {
			return
		}
		status := http.StatusNoContent
		if customStatus, custom := f.StatusOn[call]; custom {
			status = customStatus
		}
		if status == http.StatusNoContent {
			onDeleted()
		}
		w.WriteHeader(status)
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
	mux.HandleFunc("DELETE /api/users/{sub}/sessions/{sid}", func(w http.ResponseWriter, r *http.Request) {
		handleDelete(w, r, func() {
			f.Sessions = removeItem(f.Sessions, r.PathValue("sid"))
		})
	})
	mux.HandleFunc("GET /api/users/{sub}/grants", func(w http.ResponseWriter, r *http.Request) {
		writeGuardedJSON(w, r, func() any {
			items := make([]map[string]string, 0, len(f.Grants))
			for _, gid := range f.Grants {
				items = append(items, map[string]string{"id": gid})
			}
			return map[string]any{"grants": items}
		})
	})
	mux.HandleFunc("DELETE /api/users/{sub}/grants/{gid}", func(w http.ResponseWriter, r *http.Request) {
		handleDelete(w, r, func() {
			f.Grants = removeItem(f.Grants, r.PathValue("gid"))
		})
	})

	return mux
}
