//go:build integration

package server

import (
	"bytes"
	"encoding/json"
	"log"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"

	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

const pinsPath = "/api/pinned-sentences"

type pinsFixture struct {
	db           *gorm.DB
	cfg          *config.Config
	owner, other string
}

func newPinsFixture(t *testing.T) pinsFixture {
	t.Helper()
	jwks := clerktest.NewEnv(t)
	cfg := config.Default()
	cfg.Clerk = jwks.Config()
	cfg.RateLimit.Burst = 300
	db := sqlitextest.Open(t)
	token := func(id, sub, email string) string {
		if err := db.Exec("INSERT INTO users (id, auth_subject, email) VALUES (?, ?, ?)", id, sub, email).Error; err != nil {
			t.Fatal(err)
		}
		return jwks.SignSessionToken(t, jwt.MapClaims{"sub": sub, "email": email})
	}
	return pinsFixture{db, cfg, token("pin-owner", nonAdminSub, "owner@example.com"), token("pin-other", adminSub, "other@example.com")}
}

func (f pinsFixture) serve(t *testing.T) string {
	t.Helper()
	cfg := *f.cfg
	server := httptest.NewServer(setupRouterWithClients(f.db, &cfg, metrics.New(), nil, (&fakeClerkBackend{}).client(t)))
	t.Cleanup(server.Close)
	return server.URL
}

func TestPinnedSentencesDisabledByDefault(t *testing.T) {
	f := newPinsFixture(t)
	defaultEnabled := f.cfg.PinnedSentencesEnabled
	trace := f.traceSQL()
	f.cfg.PinnedSentencesEnabled = true
	enabled := f.serve(t)
	payload := pinPayload("seed", "https://books.example/chapter", "Saved sentence.")
	pin := pinCall(t, enabled, f.owner, http.MethodPost, pinsPath, payload, 200, "")
	f.cfg.PinnedSentencesEnabled = defaultEnabled
	disabled := f.serve(t)
	trace.Reset()
	pinCall(t, disabled, f.owner, http.MethodGet, pinsPath, nil, 403, "disabled")
	pinCall(t, disabled, f.owner, http.MethodPost, pinsPath,
		pinPayload("disabled", "https://books.example/chapter", "New sentence."), 403, "disabled")
	pinCall(t, disabled, f.owner, http.MethodDelete, pinsPath+"/"+pin["id"].(string), nil, 403, "disabled")
	if strings.Contains(trace.String(), "pinned_sentences") {
		t.Fatal("disabled routes accessed the pins table")
	}
	f.cfg.PinnedSentencesEnabled = true
	assertPinCount(t, f.serve(t), f.owner, 1)
}

func (f *pinsFixture) traceSQL() *bytes.Buffer {
	trace := new(bytes.Buffer)
	f.db = f.db.Session(&gorm.Session{Logger: gormlogger.New(log.New(trace, "", 0), gormlogger.Config{LogLevel: gormlogger.Info})})
	return trace
}

func pinPayload(requestID, sourceURL, sentence string) map[string]any {
	return map[string]any{
		"requestId": requestID, "bookKey": "https://books.example/novel",
		"anchor": map[string]any{
			"sentence": sentence, "sourceUrl": sourceURL, "title": "Novel",
			"before": "", "after": "Next", "offset": float64(12),
			"articleLength": float64(4096), "occurredAt": float64(1700000000000),
		},
	}
}

func pinCall(t *testing.T, base, token, method, path string, payload any, want int, code string) map[string]any {
	t.Helper()
	status, body := doJSONBody(t, method, base+path, token, payload)
	if status != want || (code != "" && (len(body) != 1 || body["code"] != code)) {
		t.Fatalf("%s %s: got %d %v, want %d %s", method, path, status, body, want, code)
	}
	return body
}

func TestPinnedSentencesRoundTripAndSQLPrivacy(t *testing.T) {
	f := newPinsFixture(t)
	f.cfg.PinnedSentencesEnabled = true
	trace := f.traceSQL()
	base := f.serve(t)
	pins := make(map[string]any)
	for _, chapter := range []string{"one", "two"} {
		source := "https://books.example/novel/" + chapter
		payload := pinPayload(chapter, source, strings.Repeat("界", 341)+"!")
		pin := pinCall(t, base, f.owner, http.MethodPost, pinsPath, payload, 200, "")
		id, _ := pin["id"].(string)
		if id == "" || len(pin) != 3 || pin["bookKey"] != payload["bookKey"] || !reflect.DeepEqual(pin["anchor"], payload["anchor"]) {
			t.Fatalf("invalid pin response: %v", pin)
		}
		pins[id] = pin
		if query := trace.String(); !strings.Contains(query, "INSERT INTO `pinned_sentences`") ||
			strings.Contains(query, source) || strings.Contains(query, payload["bookKey"].(string)) || strings.Contains(query, "界") {
			t.Fatal("pin SQL was absent or contained private values")
		}
	}
	list := pinCall(t, base, f.owner, http.MethodGet, pinsPath, nil, 200, "")
	got := make(map[string]any)
	for _, row := range list["pins"].([]any) {
		pin := row.(map[string]any)
		got[pin["id"].(string)] = pin
	}
	if len(list["pins"].([]any)) != 2 || !maps.EqualFunc(pins, got, reflect.DeepEqual) {
		t.Fatalf("round trip: %v", list)
	}
}

func TestPinnedSentencesPreserveSurrogateContext(t *testing.T) {
	f := newPinsFixture(t)
	f.cfg.PinnedSentencesEnabled = true
	ts, done := e2eServer(t, f.db, f.cfg)
	defer done()
	payload := pinPayload("surrogate", "https://books.example/chapter", "Valid sentence.")
	anchor := payload["anchor"].(map[string]any)
	before := `"\uD800` + strings.Repeat("x", 31) + `"`
	anchor["before"] = json.RawMessage(before)
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	status, created := call(t, ts, http.MethodPost, pinsPath, f.owner, string(raw))
	if status != 200 || !strings.Contains(created, `"before":`+before) {
		t.Errorf("create: got %d %s, want 200 with the original context", status, created)
	}
	status, listed := call(t, ts, http.MethodGet, pinsPath, f.owner, "")
	if status != 200 || !strings.Contains(listed, `"before":`+before) {
		t.Errorf("list: got %d %s, want 200 with the original context", status, listed)
	}
	status, replay := call(t, ts, http.MethodPost, pinsPath, f.owner, string(raw))
	if status != 200 || replay != created {
		t.Errorf("replay: got %d %s, want the original response", status, replay)
	}
	anchor["before"] = json.RawMessage(strings.Replace(before, `\uD800`, `\uD801`, 1))
	pinCall(t, ts.URL, f.owner, http.MethodPost, pinsPath, payload, 409, "request-conflict")
}

func TestPinnedSentencesRejectInvalidAnchors(t *testing.T) {
	f := newPinsFixture(t)
	f.cfg.PinnedSentencesEnabled = true
	base := f.serve(t)
	for name, change := range map[string]map[string]any{
		"empty sentence":               {"sentence": ""},
		"oversize sentence":            {"sentence": strings.Repeat("界", 342)},
		"unnormalized sentence":        {"sentence": "A  sentence."},
		"non-ASCII whitespace":         {"sentence": "A\u00a0sentence."},
		"context over 32 UTF-16 units": {"before": strings.Repeat("😀", 17)},
		"negative offset":              {"offset": -1},
		"fractional offset":            {"offset": 1.5},
		"offset past article":          {"articleLength": 11},
		"null context":                 {"after": nil},
		"non-string context":           {"after": false},
		"missing title":                {"title": nil},
		"invalid timestamp":            {"occurredAt": "yesterday"},
		"unnormalized chapter":         {"sourceUrl": "https://books.example/chapter?utm_source=share"},
	} {
		t.Run(name, func(t *testing.T) {
			payload := pinPayload(name, "https://books.example/chapter", "Valid sentence.")
			maps.Copy(payload["anchor"].(map[string]any), change)
			pinCall(t, base, f.owner, http.MethodPost, pinsPath, payload, 400, "invalid-input")
		})
	}
	payload := pinPayload("bad-book", "https://books.example/chapter", "Valid sentence.")
	payload["bookKey"] = "https://books.example/book#chapter"
	pinCall(t, base, f.owner, http.MethodPost, pinsPath, payload, 400, "invalid-input")
}

func TestPinnedSentencesReplayAndConcurrentBookCap(t *testing.T) {
	f := newPinsFixture(t)
	f.cfg.PinnedSentencesEnabled = true
	base := f.serve(t)
	payload := func(id int) map[string]any {
		return pinPayload(strconv.Itoa(id), "https://books.example/chapter", "A sentence.")
	}
	first := pinCall(t, base, f.owner, http.MethodPost, pinsPath, payload(1), 200, "")
	if replay := pinCall(t, base, f.owner, http.MethodPost, pinsPath, payload(1), 200, ""); !reflect.DeepEqual(first, replay) {
		t.Fatalf("replay returned %v, want %v", replay, first)
	}
	for id := 2; id <= 99; id++ {
		pinCall(t, base, f.owner, http.MethodPost, pinsPath, payload(id), 200, "")
	}
	type result struct {
		id, status int
		body       map[string]any
		err        error
	}
	results := make(chan result, 2)
	start := make(chan struct{})
	for _, id := range []int{100, 101} {
		go func() {
			<-start
			status, body, err := requestJSONBody(http.MethodPost, base+pinsPath, f.owner, payload(id))
			results <- result{id, status, body, err}
		}()
	}
	close(start)
	a, b := <-results, <-results
	if b.status == 200 {
		a, b = b, a
	}
	if a.err != nil || b.err != nil || a.status != 200 || b.status != 409 || b.body["code"] != "pin-limit" {
		t.Fatalf("concurrent cap: winner %+v, loser %+v", a, b)
	}
	if replay := pinCall(t, base, f.owner, http.MethodPost, pinsPath, payload(a.id), 200, ""); !reflect.DeepEqual(a.body, replay) {
		t.Fatalf("replay at cap: got %v, want %v", replay, a.body)
	}
	changed := payload(a.id)
	changed["anchor"].(map[string]any)["sentence"] = "A different sentence."
	pinCall(t, base, f.owner, http.MethodPost, pinsPath, changed, 409, "request-conflict")
	list := pinCall(t, base, f.owner, http.MethodGet, pinsPath, nil, 200, "")["pins"].([]any)
	if len(list) != 100 || !slices.ContainsFunc(list, func(pin any) bool { return reflect.DeepEqual(pin, first) }) {
		t.Fatalf("cap lost existing pins: got %d pins", len(list))
	}
	newBook := payload(b.id)
	newBook["bookKey"] = "https://books.example/sequel"
	pinCall(t, base, f.owner, http.MethodPost, pinsPath, newBook, 200, "")
}

func TestPinnedSentencesDeleteIsIdempotentAndAccountScoped(t *testing.T) {
	f := newPinsFixture(t)
	f.cfg.PinnedSentencesEnabled = true
	base := f.serve(t)
	payload := pinPayload("shared-request", "https://books.example/chapter", "A sentence.")
	pin := pinCall(t, base, f.owner, http.MethodPost, pinsPath, payload, 200, "")
	path := pinsPath + "/" + pin["id"].(string)
	pinCall(t, base, f.other, http.MethodDelete, path, nil, 204, "")
	assertPinCount(t, base, f.other, 0)
	assertPinCount(t, base, f.owner, 1)
	pinCall(t, base, f.other, http.MethodPost, pinsPath, payload, 200, "")
	pinCall(t, base, f.owner, http.MethodDelete, path, nil, 204, "")
	pinCall(t, base, f.owner, http.MethodDelete, path, nil, 204, "")
	assertPinCount(t, base, f.owner, 0)
	assertPinCount(t, base, f.other, 1)
}

func assertPinCount(t *testing.T, base, token string, want int) {
	t.Helper()
	body := pinCall(t, base, token, http.MethodGet, pinsPath, nil, 200, "")
	if pins, ok := body["pins"].([]any); !ok || len(pins) != want {
		t.Fatalf("want %d pins, got %v", want, body)
	}
}

func TestPinnedSentencesAccountDeletion(t *testing.T) {
	for _, route := range []string{"self", "admin"} {
		t.Run(route, func(t *testing.T) {
			f := newPinsFixture(t)
			f.cfg.PinnedSentencesEnabled = true
			f.cfg.Admin.AuthSubjects = []string{adminSub}
			f.cfg.Account.EmailHMACKey = "test-hmac"
			enabled := f.serve(t)
			for _, token := range []string{f.owner, f.other} {
				pinCall(t, enabled, token, http.MethodPost, pinsPath,
					pinPayload("seed", "https://books.example/chapter", "A sentence."), 200, "")
			}
			f.cfg.PinnedSentencesEnabled = false
			disabled := f.serve(t)

			// Hold one POST just after its OIDC lookup finds the account.
			resolved, release := make(chan struct{}), make(chan struct{})
			defer close(release)
			var paused atomic.Bool
			if err := f.db.Callback().Query().After("gorm:query").Register("pause_pin_owner_lookup", func(tx *gorm.DB) {
				if user, ok := tx.Statement.Dest.(*sqlitex.User); ok && user.Id == "pin-owner" && paused.CompareAndSwap(false, true) {
					close(resolved)
					<-release
				}
			}); err != nil {
				t.Fatal(err)
			}
			result := make(chan int, 1)
			go func() {
				status, _, err := requestJSONBody(http.MethodPost, enabled+pinsPath, f.owner,
					pinPayload("in-flight", "https://books.example/chapter", "A late sentence."))
				if err != nil {
					t.Error(err)
				}
				result <- status
			}()
			select {
			case <-resolved:
			case <-time.After(5 * time.Second):
				t.Fatal("POST did not resolve its account")
			}

			if route == "self" {
				pinCall(t, disabled, f.owner, http.MethodDelete, "/api/me", map[string]string{"confirmation": "DELETE"}, 200, "")
			} else {
				pinCall(t, disabled, f.other, http.MethodDelete, "/api/admin/users/pin-owner", nil, 200, "")
			}
			deletionCount(t, f.db, "SELECT count(*) FROM pinned_sentences WHERE user_id = 'pin-owner'", 0)
			release <- struct{}{}
			select {
			case status := <-result:
				if status != http.StatusForbidden {
					t.Fatalf("in-flight POST after deletion: got %d, want 403", status)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("in-flight POST did not finish")
			}
			deletionCount(t, f.db, "SELECT count(*) FROM pinned_sentences WHERE user_id = 'pin-owner'", 0)
			assertPinCount(t, enabled, f.other, 1)
		})
	}
}
