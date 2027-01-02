//go:build integration

package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	sqlitextest "enx-api/schema/schematest"

	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

const readingPositionsPath = "/api/reading-positions"
const readingBook = "https://example.com/?enx-tomeshelf-book=War+%26+Peace"

func positionInput(book string, occurredAt float64) map[string]any {
	return map[string]any{"bookKey": book, "anchor": map[string]any{
		"sentence": "A reading position 📖.", "before": "Before ", "after": " After",
		"offset": float64(37), "articleLength": float64(106), "title": "Chapter two",
		"sourceUrl": "https://example.com/chapter%20two?edition=2&lang=en", "occurredAt": occurredAt,
	}}
}

func readingFixture(t *testing.T) (*gorm.DB, *config.Config, func(string) string) {
	t.Helper()
	jwks := clerktest.NewEnv(t)
	cfg := noTrialConfig()
	cfg.Clerk = jwks.Config()
	return sqlitextest.Open(t), cfg, func(subject string) string {
		return jwks.SignSessionToken(t, jwt.MapClaims{"sub": subject, "email": subject + "@example.com"})
	}
}

func readingQuery(endpoint, book string) string {
	return endpoint + "?bookKey=" + url.QueryEscape(book)
}

func expectJSON(t *testing.T, method, endpoint, token string, payload any, status int, expected map[string]any) {
	t.Helper()
	code, body := doJSONBody(t, method, endpoint, token, payload)
	if code != status || !reflect.DeepEqual(body, expected) {
		t.Fatalf("%s %s: got %d %v, want %d %v", method, endpoint, code, body, status, expected)
	}
}

func TestReadingPositionsRoundTrip(t *testing.T) {
	db, cfg, sign := readingFixture(t)
	t.Setenv("READING_POSITIONS_ENABLED", "true")
	loaded, err := config.Load("")
	if err != nil {
		t.Fatal(err)
	}
	// Keep the production config loaded from the environment and substitute
	// only the local test identity provider and trial settings.
	loaded.Clerk, loaded.OIDC, loaded.AuthProvider = cfg.Clerk, cfg.OIDC, cfg.AuthProvider
	loaded.Credits.Trial = cfg.Credits.Trial
	ts, done := e2eServer(t, db, loaded)
	defer done()

	endpoint := ts.URL + readingPositionsPath
	token := sign("reader_positions")
	input := positionInput(readingBook, 1760000000000.5)
	saved := map[string]any{"position": input["anchor"]}
	expectJSON(t, http.MethodGet, endpoint, "", nil, http.StatusUnauthorized, map[string]any{"error": "missing authorization header"})
	expectJSON(t, http.MethodGet, endpoint, token, nil, 200, map[string]any{"positions": []any{}})
	expectJSON(t, http.MethodGet, readingQuery(endpoint, readingBook), token, nil, 200, map[string]any{"position": nil})
	expectJSON(t, http.MethodPut, endpoint, token, input, 200, saved)
	expectJSON(t, http.MethodGet, readingQuery(endpoint, readingBook), token, nil, 200, saved)
	expectJSON(t, http.MethodGet, endpoint, token, nil, 200, map[string]any{"positions": []any{input}})
}

func enabledReadingServer(t *testing.T) (*httptest.Server, string) {
	t.Helper()
	db, cfg, sign := readingFixture(t)
	cfg.ReadingPositionsEnabled = true
	ts, done := e2eServer(t, db, cfg)
	t.Cleanup(done)
	return ts, sign("reader_positions")
}

func TestReadingPositionsPreserveSurrogateContext(t *testing.T) {
	ts, token := enabledReadingServer(t)
	input := positionInput(readingBook, 1)
	input["anchor"].(map[string]any)["after"] = json.RawMessage(`"\uD800"`)
	body, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	status, raw := call(t, ts, http.MethodPut, readingPositionsPath, token, string(body))
	if status != 200 || !strings.Contains(raw, `"after":"\uD800"`) {
		t.Fatalf("save: got %d %s, want 200 with the original context", status, raw)
	}
	status, raw = call(t, ts, http.MethodGet, readingPositionsPath, token, "")
	if status != 200 || !strings.Contains(raw, `"after":"\uD800"`) {
		t.Fatalf("list: got %d %s, want 200 with the original context", status, raw)
	}
}

func TestReadingPositionsKeepStrictlyNewestAnchor(t *testing.T) {
	ts, token := enabledReadingServer(t)
	endpoint := ts.URL + readingPositionsPath
	newest := positionInput(readingBook, 100)
	saved := map[string]any{"position": newest["anchor"]}
	expectJSON(t, http.MethodPut, endpoint, token, newest, 200, saved)
	for _, occurredAt := range []float64{100, 99} {
		stale := positionInput(readingBook, occurredAt)
		stale["anchor"].(map[string]any)["sentence"] = "An equal or older operation."
		expectJSON(t, http.MethodPut, endpoint, token, stale, 200, saved)
	}
	newer := positionInput(readingBook, 101)
	expectJSON(t, http.MethodPut, endpoint, token, newer, 200, map[string]any{"position": newer["anchor"]})
	expectJSON(t, http.MethodGet, readingQuery(endpoint, readingBook), token, nil, 200, map[string]any{"position": newer["anchor"]})
}

func TestReadingPositionsEvictLeastRecentlyUsedBook(t *testing.T) {
	ts, token := enabledReadingServer(t)
	endpoint := ts.URL + readingPositionsPath
	book := func(i int) string { return fmt.Sprintf("https://example.com/book/%d", i) }
	put := func(i int, at float64) {
		input := positionInput(book(i), at)
		expectJSON(t, http.MethodPut, endpoint, token, input, 200, map[string]any{"position": input["anchor"]})
	}
	resume := func(i int, expected any) {
		expectJSON(t, http.MethodGet, readingQuery(endpoint, book(i)), token, nil, 200, map[string]any{"position": expected})
	}
	for i := 0; i < 20; i++ {
		put(i, 2)
	}
	resume(0, positionInput(book(0), 2)["anchor"])
	put(1, 3)
	expectJSON(t, http.MethodPut, endpoint, token, positionInput(book(2), 1), 200, map[string]any{
		"position": positionInput(book(2), 2)["anchor"],
	})
	code, body := doJSON(t, http.MethodGet, endpoint, token)
	if positions, _ := body["positions"].([]any); code != 200 || len(positions) != 20 {
		t.Fatalf("before eviction: %d %v", code, body)
	}

	put(20, 1)
	resume(2, nil)
	resume(0, positionInput(book(0), 2)["anchor"])
	resume(1, positionInput(book(1), 3)["anchor"])
	resume(3, positionInput(book(3), 2)["anchor"])
	resume(20, positionInput(book(20), 1)["anchor"])
}

func TestReadingPositionsRejectInvalidAnchors(t *testing.T) {
	ts, token := enabledReadingServer(t)
	endpoint := ts.URL + readingPositionsPath
	input := positionInput(readingBook, 1)
	saved := map[string]any{"position": input["anchor"]}
	invalid := map[string]any{"code": "invalid_position"}
	expectJSON(t, http.MethodPut, endpoint, token, input, 200, saved)

	for _, tc := range []struct {
		field string
		value any
	}{
		{"sentence", strings.Repeat("界", 342)},
		{"sentence", "two\u00a0words"},
		{"offset", 106.5},
		{"offset", 107},
		{"offset", json.Number("1e309")},
		{"articleLength", nil},
		{"articleLength", json.Number("1e309")},
		{"before", strings.Repeat("📖", 17)},
		{"after", nil},
		{"title", nil},
		{"occurredAt", "1"},
		{"occurredAt", json.Number("1e309")},
		{"sourceUrl", "https://x.com/a/status/1?t=tracking"},
		{"sourceUrl", "https://user@example.com/chapter"},
		{"sourceUrl", "https://example.com/a}b"},
		{"bookKey", "https://example.com"},
		{"bookKey", "https://example.com/a}b"},
		{"bookKey", "https://example.com/%2e/chapter"},
		{"bookKey", "https://example.com/chapter#fragment"},
	} {
		candidate := positionInput(readingBook, 2)
		if tc.field == "bookKey" {
			candidate[tc.field] = tc.value
		} else {
			candidate["anchor"].(map[string]any)[tc.field] = tc.value
		}
		expectJSON(t, http.MethodPut, endpoint, token, candidate, 400, invalid)
	}

	// An anchor followed by another JSON value is an invalid request body.
	var body map[string]any
	code, raw := call(t, ts, http.MethodPut,
		readingPositionsPath, token, `{"bookKey":"https://example.com/?enx-tomeshelf-book=War+%26+Peace","anchor":{"sentence":"Overwrite.","before":"","after":"","offset":0,"articleLength":10,"sourceUrl":"https://example.com/","title":"","occurredAt":3}} {}`)
	if err := json.Unmarshal([]byte(raw), &body); err != nil || code != 400 || !reflect.DeepEqual(body, invalid) {
		t.Fatalf("malformed body: got %d %s", code, raw)
	}
	expectJSON(t, http.MethodGet, endpoint+"?bookKey=", token, nil, 400, invalid)
	expectJSON(t, http.MethodGet, readingQuery(endpoint, readingBook), token, nil, 200, saved)
}

func TestReadingPositionsGateRetainsDataAndRunsBeforeSignIn(t *testing.T) {
	db, cfg, sign := readingFixture(t)
	cfg.ReadingPositionsEnabled = true
	on, closeOn := e2eServer(t, db, cfg)
	defer closeOn()
	owner := sign("owner")
	input := positionInput(readingBook, 1)
	saved := map[string]any{"position": input["anchor"]}
	expectJSON(t, http.MethodPut, on.URL+readingPositionsPath, owner, input, 200, saved)

	t.Setenv("PINNED_SENTENCES_ENABLED", "true")
	for _, flag := range []string{"", "false"} {
		t.Setenv("READING_POSITIONS_ENABLED", flag)
		loaded, err := config.Load("")
		if err != nil {
			t.Fatal(err)
		}
		cfg.ReadingPositionsEnabled = loaded.ReadingPositionsEnabled
		off, closeOff := e2eServer(t, db, cfg)
		defer closeOff()
		endpoint := off.URL + readingPositionsPath
		disabled := map[string]any{"code": "feature_disabled"}
		expectJSON(t, http.MethodGet, endpoint, "", nil, 503, disabled)
		expectJSON(t, http.MethodGet, readingQuery(endpoint, readingBook), owner, nil, 503, disabled)
		expectJSON(t, http.MethodPut, endpoint, owner, positionInput(readingBook, 2), 503, disabled)
	}
	expectJSON(t, http.MethodGet, readingQuery(on.URL+readingPositionsPath, readingBook), owner, nil, 200, saved)
}

func TestReadingPositionsDeletionRejectsInFlightWrite(t *testing.T) {
	db, cfg, sign := readingFixture(t)
	cfg.ReadingPositionsEnabled = true
	cfg.Account.EmailHMACKey = "test-key"
	on, closeOn := e2eServer(t, db, cfg)
	defer closeOn()
	cfg.ReadingPositionsEnabled = false
	off := httptest.NewServer(setupRouterWithClients(db, cfg, metrics.New(), nil, (&fakeClerkBackend{}).client(t)))
	defer off.Close()

	owner, other := sign("owner"), sign("other")
	endpoint := on.URL + readingPositionsPath
	query := readingQuery(endpoint, readingBook)
	input, otherInput := positionInput(readingBook, 1), positionInput(readingBook, 2)
	expectJSON(t, http.MethodPut, endpoint, owner, input, 200, map[string]any{"position": input["anchor"]})
	expectJSON(t, http.MethodGet, query, other, nil, 200, map[string]any{"position": nil})
	expectJSON(t, http.MethodPut, endpoint, other, otherInput, 200, map[string]any{"position": otherInput["anchor"]})

	// The server sends 100 Continue when the authenticated handler starts
	// reading the body. Hold it there while the other server deletes the account.
	started, status := make(chan struct{}), make(chan int, 1)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{Got100Continue: func() { close(started) }})
	reader, writer := io.Pipe()
	defer func() { _ = writer.Close() }()
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, endpoint, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+owner)
	req.Header.Set("Expect", "100-continue")
	go func() {
		resp, err := on.Client().Do(req)
		if err != nil {
			status <- 0
			return
		}
		defer func() { _ = resp.Body.Close() }()
		status <- resp.StatusCode
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("the write never reached the authenticated handler")
	}
	code, body := doJSONBody(t, http.MethodDelete, off.URL+"/api/me", owner, map[string]string{"confirmation": "DELETE"})
	if code != 200 || body["success"] != true {
		t.Fatalf("gate-off deletion: got %d %v", code, body)
	}
	if err := json.NewEncoder(writer).Encode(positionInput(readingBook, 3)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if got := <-status; got != http.StatusForbidden {
		t.Fatalf("in-flight write after deletion: got %d, want 403", got)
	}
	expectJSON(t, http.MethodGet, query, other, nil, 200, map[string]any{"position": otherInput["anchor"]})
	var count int64
	if err := db.Table("reading_positions").Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("remaining positions: got %d, want only the other account's position; error %v", count, err)
	}
}

func TestReadingPositionsKeepValuesOutOfSQLLogs(t *testing.T) {
	for _, mode := range []struct {
		name  string
		level gormlogger.LogLevel
		slow  time.Duration
		trace string
	}{
		{"debug", gormlogger.Info, 0, "UPDATE reading_positions"},
		{"slow", gormlogger.Warn, time.Nanosecond, "SLOW SQL"},
		{"error", gormlogger.Error, 0, "fixture write failure"},
	} {
		t.Run(mode.name, func(t *testing.T) {
			db, cfg, sign := readingFixture(t)
			cfg.ReadingPositionsEnabled = true
			var output bytes.Buffer
			tracer := gormlogger.New(log.New(&output, "", 0), gormlogger.Config{LogLevel: mode.level, SlowThreshold: mode.slow})
			ts, done := e2eServer(t, db.Session(&gorm.Session{Logger: tracer}), cfg)
			defer done()
			endpoint, token := ts.URL+readingPositionsPath, sign("reader_log")
			input := positionInput(readingBook, 1)
			saved := map[string]any{"position": input["anchor"]}
			expectJSON(t, http.MethodPut, endpoint, token, input, 200, saved)
			expectJSON(t, http.MethodGet, readingQuery(endpoint, readingBook), token, nil, 200, saved)
			expectJSON(t, http.MethodGet, endpoint, token, nil, 200, map[string]any{"positions": []any{input}})
			if err := db.Exec(`CREATE TRIGGER fail_position BEFORE INSERT ON reading_positions
				BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END`).Error; err != nil {
				t.Fatal(err)
			}
			expectJSON(t, http.MethodPut, endpoint, token, positionInput(readingBook, 2), 500,
				map[string]any{"code": "reading_positions_unavailable"})
			done()
			logged := output.String()
			if !strings.Contains(logged, mode.trace) || !strings.Contains(logged, "reading_positions") {
				t.Fatal("position SQL did not exercise the configured trace")
			}
			for _, value := range []string{"War+%26+Peace", "chapter%20two", "A reading position", "Before ", " After"} {
				if strings.Contains(logged, value) {
					t.Fatalf("%s SQL trace contains an anchor or book key value", mode.name)
				}
			}
		})
	}
}
