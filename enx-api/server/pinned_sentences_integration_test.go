//go:build integration

package server

import (
	"bytes"
	"log"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/utils/sqlitex/sqlitextest"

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
	server := httptest.NewServer(setupRouterWithClients(f.db, f.cfg, metrics.New(), nil, (&fakeClerkBackend{}).client(t)))
	t.Cleanup(server.Close)
	return server.URL
}

func TestPinnedSentencesDisabledByDefault(t *testing.T) {
	t.Setenv("PINNED_SENTENCES_ENABLED", "")
	t.Setenv("READING_POSITIONS_ENABLED", "true")
	f := newPinsFixture(t)
	base := f.serve(t)
	for method, path := range map[string]string{
		http.MethodGet: pinsPath, http.MethodPost: pinsPath, http.MethodDelete: pinsPath + "/existing",
	} {
		status, body := doJSON(t, method, base+path, f.owner)
		if status != http.StatusForbidden || body["code"] != "disabled" {
			t.Fatalf("%s: got %d %v, want 403 disabled", method, status, body)
		}
	}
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
	var trace bytes.Buffer
	f.db = f.db.Session(&gorm.Session{Logger: gormlogger.New(log.New(&trace, "", 0), gormlogger.Config{LogLevel: gormlogger.Info})})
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
			t.Fatalf("pin SQL was absent or contained private values: %s", query)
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
