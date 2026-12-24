//go:build integration

package server

import (
	"io"
	"net/http"
	"strconv"
	"strings"

	"enx-api/config"
	"testing"
)

const recordingPath = "/api/pronunciation/recording"
const anonymousRecordingPath = "/api/anonymous/pronunciation/recording"

func TestPronunciationUnavailableWithoutIndex(t *testing.T) {
	base, _, token := adminDictEnv(t)
	for path, auth := range map[string]string{recordingPath: token, anonymousRecordingPath: ""} {
		status, body := doJSONBody(t, http.MethodPost, base+path, auth, map[string]string{"word": "went"})
		if status != http.StatusOK || body["status"] != "unavailable" || body["recording"] != nil {
			t.Errorf("%s = %d %v, want unavailable", path, status, body)
		}
	}
	if reply := lookupAnon(t, base, anonDeviceA, "hello"); reply.status != http.StatusOK || reply.body["Status"] != "found" {
		t.Errorf("dictionary = %+v, want found", reply)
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
		{"application/json", `{"word":9}`, 400},
		{"application/json", `{"word":" "}`, 400},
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
	if _, err := io.Copy(io.Discard, resp.Body); err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, resp.Header
}

func TestPronunciationAccessRefusals(t *testing.T) {
	cfg := noTrialConfig()
	cfg.AnonymousLookup.Enabled = false
	base, _, token := adminDictEnvWithConfig(t, cfg)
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
	}
}

func TestPronunciationRequestBuckets(t *testing.T) {
	for _, header := range []string{"", "CF-Connecting-IP"} {
		t.Run("header="+header, func(t *testing.T) {
			cfg := noTrialConfig()
			cfg.RateLimit = config.RateLimit{RequestsPerSecond: 0.001, Burst: 1}
			cfg.AnonymousLookup.ClientIPHeader = header
			base, admin, token := adminDictEnvWithConfig(t, cfg)
			check := func(path, auth, ip string, want int) {
				t.Helper()
				status, headers := postPronunciation(t, base+path, auth, "application/json", pronunciationRequest, ip)
				if status != want {
					t.Fatalf("%s from %q = %d, want %d", path, ip, status, want)
				}
				if seconds, _ := strconv.Atoi(headers.Get("Retry-After")); want == 429 && seconds < 1 {
					t.Errorf("Retry-After = %q", headers.Get("Retry-After"))
				}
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
