//go:build integration

package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync/atomic"

	"enx-api/config"
	"enx-api/email"
	"enx-api/metrics"
	"enx-api/pronunciation"
	"enx-api/utils/sqlitex"
	"testing"

	"gorm.io/gorm"
)

const recordingPath = "/api/pronunciation/recording"
const anonymousRecordingPath = "/api/anonymous/pronunciation/recording"

func TestPronunciationUnusableIndexKeepsDictionaryAvailable(t *testing.T) {
	for _, state := range []string{"unset", "missing file", "unsupported version", "failed query", "too many rows"} {
		t.Run(state, func(t *testing.T) {
			cfg := noTrialConfig()
			var db *sql.DB
			switch state {
			case "missing file":
				cfg.Pronunciation.DBPath = filepath.Join(t.TempDir(), "absent.db")
			case "unsupported version", "failed query", "too many rows":
				cfg.Pronunciation.DBPath, db = pronunciationFixture(t, "US", "General-American")
			}
			if state == "unsupported version" {
				execPronunciationSQL(t, db, "UPDATE meta SET value='2' WHERE key='schema_version'")
			}
			base, _, token := adminDictEnvWithConfig(t, cfg)
			if state == "failed query" {
				execPronunciationSQL(t, db, "DROP INDEX pronunciation_lookup")
			}
			if state == "too many rows" {
				execPronunciationSQL(t, db, `WITH RECURSIVE copies(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM copies WHERE n<255)
INSERT INTO evidence SELECT key,page_id,json_set(candidate,'$.file','alias-'||n||'.ogg') FROM evidence,copies WHERE key='went' AND page_id=3`)
			}
			for path, auth := range map[string]string{recordingPath: token, anonymousRecordingPath: ""} {
				status, body := doJSONBody(t, http.MethodPost, base+path, auth, map[string]string{"word": "went"})
				if status != 200 || body["status"] != "unavailable" || body["recording"] != nil {
					t.Errorf("%s = %d %v, want unavailable", path, status, body)
				}
			}
			if reply := lookupAnon(t, base, anonDeviceA, "hello"); reply.status != 200 || reply.body["Status"] != "found" {
				t.Errorf("anonymous dictionary = %+v", reply)
			}
			if status, body := doJSON(t, http.MethodGet, base+"/api/word/hello", token); status != 200 || body["Chinese"] == nil {
				t.Errorf("signed-in dictionary = %d %v", status, body)
			}
		})
	}
}

func TestPronunciationRejectsInvalidInput(t *testing.T) {
	base, _, token := adminDictEnv(t)
	for _, tc := range []struct {
		contentType, body string
		status            int
	}{
		{"text/plain", pronunciationRequest, 415},
		{"application/json", "{}", 400},
		{"application/json", `{"word":"went\there"}`, 400},
		{"application/json", `{"word":"went!"}`, 400},
		{"application/json", `{"word":"` + strings.Repeat("é", 65) + `"}`, 400},
		{"application/json", pronunciationRequest + "{}", 400},
		{"application/json", pronunciationRequest + strings.Repeat(" ", 4096-len(pronunciationRequest)), 200},
		{"application/json", pronunciationRequest + strings.Repeat(" ", 4097-len(pronunciationRequest)), 413},
	} {
		for path, auth := range map[string]string{recordingPath: token, anonymousRecordingPath: ""} {
			status, _ := postPronunciation(t, base+path, auth, tc.contentType, tc.body, "")
			if status != tc.status {
				t.Errorf("%s (%s, %.60q, %d bytes) = %d, want %d", path, tc.contentType, tc.body, len(tc.body), status, tc.status)
			}
		}
	}
}

const pronunciationRequest = `{"word":"went"}`

func postPronunciation(t *testing.T, url, token, contentType, body, ip string) (int, http.Header) {
	t.Helper()
	// Use a streaming body so the limit must hold without Content-Length.
	req, err := http.NewRequest(http.MethodPost, url, io.NopCloser(strings.NewReader(body)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("CF-Connecting-IP", ip)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	return resp.StatusCode, resp.Header
}

func TestPronunciationAccessRefusals(t *testing.T) {
	cfg := noTrialConfig()
	cfg.AnonymousLookup.Enabled = false
	base, _, token, probe := pronunciationEnvWithIndexProbe(t, cfg)
	for _, tc := range []struct {
		path, token string
		status      int
	}{
		{recordingPath, "", 401},
		{recordingPath, "invalid", 401},
		{recordingPath, token, 200},
		{anonymousRecordingPath, "", 403},
	} {
		status, _ := postPronunciation(t, base+tc.path, tc.token, "application/json", pronunciationRequest, "")
		if status != tc.status {
			t.Errorf("%s = %d, want %d", tc.path, status, tc.status)
		}
		probe.checkLookups(t, tc.path, tc.status)
	}
}

func TestPronunciationRequestBuckets(t *testing.T) {
	for _, header := range []string{"", "CF-Connecting-IP"} {
		t.Run("header="+header, func(t *testing.T) {
			cfg := noTrialConfig()
			cfg.RateLimit = config.RateLimit{RequestsPerSecond: 0.001, Burst: 1}
			cfg.AnonymousLookup.ClientIPHeader = header
			base, admin, token, probe := pronunciationEnvWithIndexProbe(t, cfg)
			check := func(path, auth, ip string, want int) {
				t.Helper()
				status, headers := postPronunciation(t, base+path, auth, "application/json", pronunciationRequest, ip)
				if status != want {
					t.Fatalf("%s from %q = %d, want %d", path, ip, status, want)
				}
				if seconds, _ := strconv.Atoi(headers.Get("Retry-After")); want == 429 && seconds < 1 {
					t.Errorf("Retry-After = %q", headers.Get("Retry-After"))
				}
				probe.checkLookups(t, path, want)
			}
			check(recordingPath, token, "", 200)
			check(recordingPath, token, "", 429)
			check(recordingPath, admin, "", 200)
			check(anonymousRecordingPath, "", "", 200)
			check(anonymousRecordingPath, "", "garbage", 429)
			if header != "" {
				check(anonymousRecordingPath, "", "2001:db8:1::1", 200)
				check(anonymousRecordingPath, "", "2001:db8:1::2", 429)
				check(anonymousRecordingPath, "", "2001:db8:2::1", 200)
			} else {
				check(anonymousRecordingPath, "", "203.0.113.1", 429)
			}
			if reply := lookupAnon(t, base, anonDeviceA, "hello"); reply.status != http.StatusOK {
				t.Errorf("speaker request took the definition bucket: %+v", reply)
			}
		})
	}
}

type recordingIndexProbe struct{ calls atomic.Int32 }

func (p *recordingIndexProbe) Resolve(context.Context, string) (*pronunciation.Recording, error) {
	p.calls.Add(1)
	return nil, nil
}

func (p *recordingIndexProbe) checkLookups(t *testing.T, path string, wantStatus int) {
	t.Helper()
	var want int32
	if wantStatus == http.StatusOK {
		want = 1
	}
	if got := p.calls.Swap(0); got != want {
		t.Errorf("%s expecting HTTP %d: index lookups = %d, want %d", path, wantStatus, got, want)
	}
}

func pronunciationEnvWithIndexProbe(t *testing.T, cfg *config.Config) (string, string, string, *recordingIndexProbe) {
	t.Helper()
	probe := new(recordingIndexProbe)
	base, admin, token, _ := adminDictEnvServed(t, cfg, func(_ *testing.T, db *gorm.DB, cfg *config.Config) (*httptest.Server, func()) {
		router := setupRouterWithRecordingIndex(db, cfg, metrics.New(), nil, externalIdentityBackend(cfg), nil, probe, email.NewSender(cfg.Resend), nil, nil)
		ts := httptest.NewServer(router)
		return ts, ts.Close
	})
	return base, admin, token, probe
}

const emptyCredit = `{"display":{"text":""},"creator":{"text":""},"source":{"text":""}}`
const customCredit = `{"display":{"text":"Credit as Reader","links":["https://example.org/credit"]},"creator":{"text":"Reader","links":["https://example.org/reader"]},"source":{"text":"Original archive","links":["https://example.org/archive"]},"notices":{"Permission":{"text":"Retain this notice","links":["https://example.org/notice"]}}}`

func pronunciationFixture(t *testing.T, usTag, otherUSTag string) (string, *sql.DB) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "recordings#v1.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	execPronunciationSQL(t, db, `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE recordings (page_id INTEGER PRIMARY KEY, commons TEXT NOT NULL);
CREATE TABLE evidence (key TEXT NOT NULL, page_id INTEGER NOT NULL REFERENCES recordings, candidate TEXT NOT NULL);
CREATE UNIQUE INDEX pronunciation_lookup ON evidence(key, page_id, candidate);
INSERT INTO meta VALUES ('schema_version','1'),('builder_version','1'),('source_date','2026-01-01');
INSERT INTO meta SELECT column1, printf('%064d',0) FROM
  (VALUES ('input_sha256'),('candidate_sha256'),('snapshot_sha256'),('outcomes_sha256'));`)
	for _, row := range []struct {
		id          int
		key, fields string
	}{
		{1, "lead", ""},
		{2, "lead", `,"ipa":"/liːd/","tags":["UK"]`},
		{20, "lead", fmt.Sprintf(`,"ipa":"/lɛd/","tags":[%q]`, usTag)},
		{100, "lead", fmt.Sprintf(`,"tags":[%q]`, otherUSTag)},
		{8, "bow", ""}, {9, "bow", `,"accent":"UK"`},
		{3, "went", `,"form":"went"`},
		{10, "went", `,"form":"went","tags":["verb"]`},
		{11, "read", ""}, {12, "read", `,"tags":["Australia"]`},
		{13, "color", ""}, {14, "color", `,"tags":["Singapore"]`},
		{4, "dog's", ""},
		{5, "dog", ""},
		{6, "unsafe", ""},
		{7, "unlicensed", ""},
	} {
		file := fmt.Sprintf("word-%d.ogg", row.id)
		url := "https://upload.wikimedia.org/" + file
		license, licenseURL := "CC0-1.0", "https://creativecommons.org/publicdomain/zero/1.0/"
		credit := emptyCredit
		switch row.id {
		case 6:
			url = "https://evil.example/file.ogg"
		case 7:
			license = "all rights reserved"
		case 20:
			credit, license, licenseURL = customCredit, "CC-BY-4.0", "https://creativecommons.org/licenses/by/4.0/"
		}
		commons := fmt.Sprintf(`{"page_id":%d,"title":"File:%s","status":"available","url":%q,"format":"ogg","description_url":"https://commons.wikimedia.org/wiki/File:%s","license":%q,"license_url":%q,"credit":%s}`,
			row.id, file, url, file, license, licenseURL, credit)
		word := row.key
		if word == "went" {
			word = "go"
		}
		evidence := fmt.Sprintf(`{"key":%q,"file":%q,"entry":{"word":%q},"recording":{"audio":%q%s}}`, row.key, file, word, file, row.fields)
		execPronunciationSQL(t, db, "INSERT INTO recordings VALUES (?,?)", row.id, commons)
		execPronunciationSQL(t, db, "INSERT INTO evidence VALUES (?,?,?)", row.key, row.id, evidence)
	}
	execPronunciationSQL(t, db, `INSERT INTO evidence SELECT key,page_id,replace(candidate,'word-20.ogg','alias.ogg') FROM evidence WHERE page_id=20`)
	return path, db
}

func execPronunciationSQL(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

func TestPronunciationDefaultsWithVersionOneIndex(t *testing.T) {
	for _, usTag := range []string{"US", "General-American"} {
		t.Run(usTag, func(t *testing.T) {
			other := "General-American"
			if usTag == other {
				other = "US"
			}
			cfg := noTrialConfig()
			cfg.Pronunciation.DBPath, _ = pronunciationFixture(t, usTag, other)
			cfg.AnonymousLookup.IPDailyLimit = 1
			base, _, token := adminDictEnvWithConfig(t, cfg)
			before := pronunciationCounters(t)
			for path, auth := range map[string]string{recordingPath: token, anonymousRecordingPath: ""} {
				for _, tc := range []struct {
					word, status string
					id           float64
				}{
					{"lead", "available", 20}, {"bow", "available", 9}, {"went", "available", 3}, {"Dog’s", "available", 4}, {"dog", "available", 5},
					{"read", "available", 12}, {"color", "available", 14},
					{"go", "missing", 0}, {"unsafe", "unavailable", 0}, {"unlicensed", "unavailable", 0},
				} {
					status, body := doJSONBody(t, http.MethodPost, base+path, auth, map[string]string{"word": tc.word})
					recording, _ := body["recording"].(map[string]any)
					if status != 200 || body["status"] != tc.status || tc.id != 0 && recording["id"] != tc.id || tc.id == 0 && body["recording"] != nil {
						t.Errorf("%s %q = %d %v, want %s (page %v)", path, tc.word, status, body, tc.status, tc.id)
					}
					switch tc.id {
					case 20:
						assertPronunciationJSON(t, recording, `{"id":20,"url":"https://upload.wikimedia.org/word-20.ogg","source":"wikimedia-commons","sourceUrl":"https://commons.wikimedia.org/wiki/File:word-20.ogg","author":"Reader","license":"CC-BY-4.0","licenseUrl":"https://creativecommons.org/licenses/by/4.0/","credit":`+customCredit+`}`)
					case 3:
						assertPronunciationJSON(t, recording["credit"], emptyCredit)
						if recording["license"] != "CC0-1.0" {
							t.Errorf("CC0 recording = %v", recording)
						}
					}
				}
			}
			if after := pronunciationCounters(t); after != before {
				t.Errorf("definitions, counters or credit ledger changed: before %v, after %v", before, after)
			}
			if reply := lookupAnon(t, base, anonDeviceA, "hello"); reply.status != http.StatusOK || reply.body["Status"] != "found" {
				t.Errorf("first anonymous definition after speaker requests = %+v", reply)
			}
		})
	}
}

func pronunciationCounters(t *testing.T) [5]int64 {
	t.Helper()
	counts := [5]int64{perUserRows(t)}
	for i, table := range []string{"words", "anonymous_device_usage", "anonymous_lookups_daily", "credit_transactions"} {
		if err := sqlitex.DB.Table(table).Count(&counts[i+1]).Error; err != nil {
			t.Fatal(err)
		}
	}
	return counts
}

func assertPronunciationJSON(t *testing.T, got any, expected string) {
	t.Helper()
	var want any
	if err := json.Unmarshal([]byte(expected), &want); err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %s (%v)", got, expected, err)
	}
}
