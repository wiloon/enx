package wiktionarybuild

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

type commonsTransport func(*http.Request) (*http.Response, error)

func (f commonsTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestCommonsEvidence(t *testing.T) {
	calls := 0
	source := NewCommonsSource(commonsTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		q := r.URL.Query()
		if q.Get("titles") != "File:a.ogg|File:b.ogg|File:gone.ogg" || q.Get("prop") != "imageinfo|videoinfo" ||
			!strings.Contains(q.Get("viprop"), "derivatives") || !strings.Contains(q.Get("iiprop"), "extmetadata") ||
			q.Get("maxlag") != "5" || !strings.Contains(r.UserAgent(), "support@catglish.com") {
			t.Fatalf("unexpected request %s (%s)", r.URL, r.UserAgent())
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"query":{
   "redirects":[{"from":"File:A.ogg","to":"File:Final.ogg"},{"from":"File:b.ogg","to":"File:A.ogg"}],
   "normalized":[{"from":"File:a.ogg","to":"File:A.ogg"}],
   "pages":[{"title":"File:gone.ogg","missing":true},{"title":"File:Final.ogg","pageid":42,
   "imageinfo":[{"url":"original","descriptionurl":"description","mime":"audio/ogg","metadata":[{"name":"codec","value":"vorbis"}],"extmetadata":{"Artist":{"value":"<b>Author</b>"},"Credit":{"value":""},"LicenseUrl":{"value":null},"Unknown":{"value":false}}}],
   "videoinfo":[{"derivatives":[{"src":"transcode","type":"audio/webm; codecs=opus"},{"src":"unknown"}]}]}]}}`))}, nil
	}), nil)
	results, err := source.Resolve(context.Background(), []string{"a.ogg", "b.ogg", "a.ogg", "gone.ogg"})
	if err != nil {
		t.Fatal(err)
	}
	if calls != 1 || len(results) != 3 {
		t.Fatalf("calls=%d results=%+v", calls, results)
	}
	for _, key := range []string{"a.ogg", "b.ogg"} {
		m := results[key]
		if m.PageID != 42 || m.Title != "File:Final.ogg" || m.UnavailableReason != "" ||
			m.Original["url"] != "original" || m.Original["descriptionurl"] != "description" || m.Original["mime"] != "audio/ogg" ||
			len(m.Derivatives) != 2 || m.Derivatives[0]["src"] != "transcode" || m.Derivatives[0]["type"] != "audio/webm; codecs=opus" ||
			m.Derivatives[1]["src"] != "unknown" || m.Derivatives[1]["type"] != nil {
			t.Fatalf("%s: %+v", key, m)
		}
		wantMetadata := []any{map[string]any{"name": "codec", "value": "vorbis"}}
		if !reflect.DeepEqual(m.Original["metadata"], wantMetadata) {
			t.Fatalf("%s: original metadata = %+v, want %+v", key, m.Original["metadata"], wantMetadata)
		}
		ext := m.Original["extmetadata"].(map[string]any)
		if ext["Artist"].(map[string]any)["value"] != "<b>Author</b>" || ext["Credit"].(map[string]any)["value"] != "" || ext["LicenseUrl"].(map[string]any)["value"] != nil || ext["Unknown"].(map[string]any)["value"] != false || ext["License"] != nil {
			t.Fatalf("extmetadata: %+v", ext)
		}
	}
	if results["gone.ogg"].UnavailableReason != "missing" {
		t.Fatal(results)
	}
}

func TestCommonsFailuresAndContinuation(t *testing.T) {
	for _, tc := range []struct {
		name      string
		responses []string
		wantError bool
	}{
		{"incomplete", []string{`{"query":{"pages":[]}}`}, true},
		{"conflicting mapping", []string{`{"query":{"normalized":[{"from":"File:a","to":"File:b"},{"from":"File:a","to":"File:c"}],"pages":[]}}`}, true},
		{"cycle", []string{`{"query":{"redirects":[{"from":"File:a","to":"File:b"},{"from":"File:b","to":"File:a"}],"pages":[]}}`}, true},
		{"API error", []string{`{"error":{"code":"badvalue"}}`}, true},
		{"invalid title", []string{`{"query":{"pages":[{"title":"File:a","invalid":true}]}}`}, true},
		{"continuation", []string{`{"continue":{"continue":"||","vicontinue":"next"},"query":{"pages":[{"title":"File:a","pageid":1,"imageinfo":[{"mime":"audio/ogg"}]}]}}`, `{"query":{"pages":[{"title":"File:a","pageid":1,"videoinfo":[{"derivatives":[{"src":"transcode"}]}]},{"title":"File:b","pageid":2,"videoinfo":[{"derivatives":[]}]}]}}`}, false},
		{"conflict", []string{`{"continue":{"continue":"||","vicontinue":"next"},"query":{"pages":[{"title":"File:a","pageid":1,"imageinfo":[{"mime":"audio/ogg"}]}]}}`, `{"query":{"pages":[{"title":"File:a","pageid":1,"imageinfo":[{"mime":"audio/wav"}]}]}}`}, true},
		{"repeated token", []string{`{"continue":{"continue":"||","vicontinue":"next"}}`, `{"continue":{"continue":"||","vicontinue":"next"}}`}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			source := NewCommonsSource(commonsTransport(func(r *http.Request) (*http.Response, error) {
				if calls >= len(tc.responses) {
					t.Fatal("extra request")
				}
				if calls == 1 && r.URL.Query().Get("vicontinue") != "next" {
					t.Fatal(r.URL)
				}
				body := tc.responses[calls]
				calls++
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
			}), nil)
			results, err := source.Resolve(context.Background(), []string{"a", "b"})
			if calls != len(tc.responses) || (err != nil) != tc.wantError {
				t.Fatalf("results=%+v err=%v", results, err)
			}
			if !tc.wantError && (results["a"].Original["mime"] != "audio/ogg" || len(results["a"].Derivatives) != 1 || results["b"].PageID != 2 || results["b"].UnavailableReason != "" || results["b"].Derivatives == nil) {
				t.Fatal(results)
			}
		})
	}
}

func TestCommonsRetry(t *testing.T) {
	calls := 0
	var waits []time.Duration
	source := NewCommonsSource(commonsTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			return &http.Response{StatusCode: 429, Header: http.Header{"Retry-After": []string{"7"}}, Body: io.NopCloser(strings.NewReader(""))}, nil
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"error":{"code":"maxlag"}}`))}, nil
	}), func(ctx context.Context, d time.Duration) error { waits = append(waits, d); return nil })
	_, err := source.Resolve(context.Background(), []string{"a"})
	if err == nil || calls != 3 || len(waits) != 2 || waits[0] != 7*time.Second || waits[1] < time.Second {
		t.Fatalf("err=%v calls=%d waits=%v", err, calls, waits)
	}
}

func TestCommonsBatches(t *testing.T) {
	keys := make([]string, 23)
	for i := range keys {
		keys[i] = fmt.Sprintf("recording%d.ogg", i)
	}
	calls := 0
	source := NewCommonsSource(commonsTransport(func(r *http.Request) (*http.Response, error) {
		titles := strings.Split(r.URL.Query().Get("titles"), "|")
		if len(titles) != min(10, len(keys)-calls*10) {
			t.Fatal(titles)
		}
		pages := make([]map[string]any, len(titles))
		for i, title := range titles {
			if title != "File:"+keys[calls*10+i] {
				t.Fatal(title)
			}
			pages[i] = map[string]any{"title": title, "pageid": calls*10 + i + 1}
		}
		calls++
		body, err := json.Marshal(map[string]any{"query": map[string]any{"pages": pages}})
		if err != nil {
			t.Fatal(err)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
	}), nil)
	results, err := source.Resolve(context.Background(), append(keys, keys[0]))
	if err != nil || calls != 3 || len(results) != 23 {
		t.Fatalf("calls=%d results=%v err=%v", calls, results, err)
	}
}

func TestCommonsCancellationAndNetwork(t *testing.T) {
	for _, cancel := range []bool{true, false} {
		t.Run(fmt.Sprint(cancel), func(t *testing.T) {
			ctx, stop := context.WithCancel(context.Background())
			defer stop()
			calls := 0
			source := NewCommonsSource(commonsTransport(func(*http.Request) (*http.Response, error) {
				calls++
				return nil, errors.New("network failed")
			}), func(context.Context, time.Duration) error {
				if cancel {
					stop()
				}
				return nil
			})
			results, err := source.Resolve(ctx, []string{"a"})
			if results != nil || err == nil {
				t.Fatalf("results=%v err=%v", results, err)
			}
			if cancel {
				if calls != 1 || !errors.Is(err, context.Canceled) {
					t.Fatalf("calls=%d err=%v", calls, err)
				}
			} else if calls != 3 {
				t.Fatalf("calls=%d", calls)
			}
		})
	}
}
