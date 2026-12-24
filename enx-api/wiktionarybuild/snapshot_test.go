package wiktionarybuild

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

type snapshotSource func(context.Context, []string) (map[string]CommonsMetadata, error)

func (s snapshotSource) Resolve(ctx context.Context, files []string) (map[string]CommonsMetadata, error) {
	return s(ctx, files)
}

func TestPronunciationSnapshotReplay(t *testing.T) {
	ctx := context.Background()
	raw := gzipped(t, []byte(pronunciationFixture))
	opts := pronunciationOptions(t, raw)
	if err := RunPronunciation(ctx, opts); err != nil {
		t.Fatal(err)
	}
	candidates, err := os.ReadFile(opts.Out)
	if err != nil {
		t.Fatal(err)
	}
	input := opts.Out
	files := []string{"dog's.ogg", "go.ogg", "list.ogg", "list2.ogg", "phrase.ogg", "read.ogg", "unknown.ogg", "went.ogg"}
	source := snapshotSource(func(_ context.Context, got []string) (map[string]CommonsMetadata, error) {
		if !reflect.DeepEqual(got, files) {
			t.Fatalf("requested files %q, want %q", got, files)
		}
		result := map[string]CommonsMetadata{}
		for _, file := range files {
			result[file] = CommonsMetadata{Title: "File:" + file, UnavailableReason: "missing"}
		}
		return result, nil
	})
	var previous []byte
	for i := range 2 {
		out := filepath.Join(filepath.Dir(input), fmt.Sprintf("snapshot-%d.jsonl", i))
		if err := RunPronunciationSnapshot(ctx, Options{Input: input, Out: out}, source); err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(out)
		if err != nil {
			t.Fatal(err)
		}
		var want bytes.Buffer
		for _, file := range files {
			fmt.Fprintf(&want, "{\"file\":%q,\"title\":%q,\"status\":\"missing\",\"reason\":\"missing\"}\n", file, "File:"+file)
		}
		outcomes := sha256.Sum256(want.Bytes())
		fmt.Fprintf(&want, "{\"format_version\":1,\"candidate_provenance\":{\"format_version\":1,\"source_date\":\"2026-10-30\",\"input_sha256\":\"%x\"},\"candidate_sha256\":\"%x\",\"outcomes_sha256\":\"%x\"}\n", sha256.Sum256(raw), sha256.Sum256(candidates), outcomes)
		if !bytes.Equal(got, want.Bytes()) || i > 0 && !bytes.Equal(got, previous) {
			t.Fatalf("got:\n%s\nwant:\n%s", got, want.Bytes())
		}
		previous = got
	}
}

const (
	snapshotCandidate = `{"file":"old name.ogg","entry":{"word":"word"},"recording":{}}` + "\n"
	snapshotFooter    = `{"format_version":1,"source_date":"2026-10-30","input_sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}` + "\n"
	originalURL       = "https://upload.wikimedia.org/wikipedia/commons/a/ab/Original.ogg"
	descriptionURL    = "https://commons.wikimedia.org/wiki/File:Original.ogg"
)

func snapshotFixture(t *testing.T, original string) map[string]any {
	t.Helper()
	opts := pronunciationOptions(t, []byte(snapshotCandidate+
		strings.Replace(snapshotCandidate, "old name.ogg", "alias.ogg", 1)+snapshotFooter))
	source := NewCommonsSource(commonsTransport(func(r *http.Request) (*http.Response, error) {
		if got := r.URL.Query().Get("titles"); got != "File:alias.ogg|File:old name.ogg" {
			t.Fatalf("unexpected Commons titles %q", got)
		}
		body := `{"query":{"redirects":[{"from":"File:alias.ogg","to":"File:Original.ogg"},{"from":"File:old name.ogg","to":"File:Original.ogg"}],
"pages":[{"title":"File:Original.ogg","pageid":42,"imageinfo":[` + original + `],
"videoinfo":[{"derivatives":[{"src":"https://upload.wikimedia.org/transcoded/Original.ogg.mp3","type":"audio/mpeg"}]}]}]}}`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	}), nil)
	if err := RunPronunciationSnapshot(context.Background(), opts, source); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(opts.Out)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSuffix(string(got), "\n"), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected two outcomes and a footer, got %s", got)
	}
	var row map[string]any
	for i, file := range []string{"alias.ogg", "old name.ogg"} {
		if err := json.Unmarshal([]byte(lines[i]), &row); err != nil {
			t.Fatal(err)
		}
		if row["file"] != file || row["title"] != "File:Original.ogg" || row["page_id"] != float64(42) {
			t.Fatalf("lost join key or identity: %s", lines[i])
		}
	}
	return row
}

func assertSnapshotStatus(t *testing.T, row map[string]any, reason string) (credit, display map[string]any) {
	t.Helper()
	if reason == "" {
		if row["status"] != "available" || row["reason"] != nil {
			t.Fatalf("expected available outcome: %+v", row)
		}
		credit, _ = row["credit"].(map[string]any)
		display, _ = credit["display"].(map[string]any)
	} else if row["status"] != "unsupported" || row["reason"] != reason || row["url"] != nil {
		t.Fatalf("expected unsupported outcome with reason %q: %+v", reason, row)
	}
	return credit, display
}

func TestPronunciationSnapshotOriginalFormats(t *testing.T) {
	ogg := func(codecs ...string) string {
		var streams []string
		for i, codec := range codecs {
			streams = append(streams, fmt.Sprintf(`{"name":%q,"value":[{"name":"type","value":%q}]}`, fmt.Sprint(i), codec))
		}
		return `[{"name":"streams","value":[` + strings.Join(streams, ",") + `]}]`
	}
	for _, tc := range []struct{ name, mediaType, mime, metadata, url, format, reason string }{
		{"MP3", "AUDIO", "audio/mpeg", "[]", originalURL, "mp3", ""},
		{"WAV", "AUDIO", "audio/wav", "[]", originalURL, "wav", ""},
		{"WAV x-wav", "AUDIO", "audio/x-wav", "[]", originalURL, "wav", ""},
		{"WAV vendor", "AUDIO", "audio/vnd.wave", "[]", originalURL, "wav", ""},
		{"Vorbis", "AUDIO", "application/ogg", ogg("Vorbis"), originalURL, "ogg", ""},
		{"Opus", "AUDIO", "audio/ogg", ogg("oPuS"), originalURL, "ogg", ""},
		{"synthetic codec only", "AUDIO", "audio/ogg", "[]", originalURL, "", "unsupported-format"},
		{"video stream", "AUDIO", "application/ogg", ogg("Vorbis", "Theora"), originalURL, "", "unsupported-format"},
		{"unknown stream", "AUDIO", "application/ogg", ogg("FLAC", "Opus"), originalURL, "", "unsupported-format"},
		{"video mediatype", "VIDEO", "audio/mpeg", "[]", originalURL, "", "unsupported-format"},
		{"unsupported MIME despite derivative", "AUDIO", "audio/flac", "[]", originalURL, "", "unsupported-format"},
		{"invalid URL", "AUDIO", "audio/mpeg", "[]", "https://user@upload.wikimedia.org:8443/original", "", "invalid-original-url"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row := snapshotFixture(t, fmt.Sprintf(`{"url":%q,"descriptionurl":%q,"mediatype":%q,"mime":%q,"metadata":%s,"codec":"opus",
"extmetadata":{"LicenseShortName":{"value":"CC0"},"LicenseUrl":{"value":"https://creativecommons.org/publicdomain/zero/1.0/"},"Artist":{"value":"Reader"}}}`,
				tc.url, descriptionURL, tc.mediaType, tc.mime, tc.metadata))
			_, display := assertSnapshotStatus(t, row, tc.reason)
			if tc.reason != "" {
				return
			}
			if row["format"] != tc.format || row["url"] != tc.url || display["text"] != "Reader" {
				t.Fatalf("unexpected original outcome: %+v", row)
			}
		})
	}
}

func TestPronunciationSnapshotLicense(t *testing.T) {
	for _, tc := range []struct{ name, short, path, extra, reason, display string }{
		{"custom credit", "CC BY-SA 4.0", "/licenses/by-sa/4.0", `,"License":{"value":"cc-by-sa-4.0"},"UsageTerms":{"value":"Creative Commons Attribution-Share Alike 4.0"},"Attribution":{"value":"<a href='/wiki/User:Reader'>Preferred &amp; Co.</a><a href='javascript:bad()'> credit</a><script>bad()</script>"},"Artist":{"value":"Reader"},"Credit":{"value":"Own work"},"CopyrightNotice":{"value":"<b>Copyright Reader</b>"}`, "", "Preferred & Co. credit"},
		{"named creator", "CC-BY-3.0", "/licenses/by/3.0/", `,"Artist":{"value":"Reader"},"Credit":{"value":"Own work"}`, "", "Reader / Own work"},
		{"CC0 retains creator", "CC0-1.0", "/publicdomain/zero/1.0/", `,"Artist":{"value":"Reader"}`, "", "Reader"},
		{"source only", "CC BY 4.0", "/licenses/by/4.0/", `,"Credit":{"value":"Own work"}`, "missing-attribution", ""},
		{"credit erased by sanitizer", "CC BY 4.0", "/licenses/by/4.0/", `,"Artist":{"value":"<script>Reader</script>"}`, "missing-attribution", ""},
		{"grant URL mismatch", "CC BY 4.0", "/licenses/by-sa/4.0/", `,"Artist":{"value":"Reader"}`, "invalid-license", ""},
		{"license disagreement", "CC BY 4.0", "/licenses/by/4.0/", `,"License":{"value":"cc-by-3.0"}`, "conflicting-license", ""},
		{"multiple terms", "CC BY 4.0", "/licenses/by/4.0/", `,"UsageTerms":{"value":"CC BY 4.0 or CC0"}`, "conflicting-license", ""},
		{"restriction", "CC BY 4.0", "/licenses/by/4.0/", `,"Restrictions":{"value":["trademark"]}`, "unresolved-conditions", ""},
		{"restriction without value", "CC BY 4.0", "/licenses/by/4.0/", `,"Artist":{"value":"Reader"},"Restrictions":{"source":"commons"}`, "unresolved-conditions", ""},
		{"permission", "CC BY 4.0", "/licenses/by/4.0/", `,"Permission":{"value":"Editorial use only"}`, "unresolved-conditions", ""},
		{"permission without value", "CC0", "/publicdomain/zero/1.0/", `,"Permission":{"source":"commons"}`, "unresolved-conditions", ""},
		{"nonfree", "CC0", "/publicdomain/zero/1.0/", `,"NonFree":{"value":true}`, "conflicting-license", ""},
		{"CC0 requires attribution", "CC0", "/publicdomain/zero/1.0/", `,"AttributionRequired":{"value":true}`, "conflicting-license", ""},
		{"CC0 is copyrighted", "CC0", "/publicdomain/zero/1.0/", `,"Copyrighted":{"value":true}`, "conflicting-license", ""},
		{"nonfree without value", "CC0", "/publicdomain/zero/1.0/", `,"NonFree":{"source":"commons"}`, "conflicting-license", ""},
		{"attribution requirement without value", "CC0", "/publicdomain/zero/1.0/", `,"AttributionRequired":{"source":"commons"}`, "conflicting-license", ""},
		{"copyright flag without value", "CC0", "/publicdomain/zero/1.0/", `,"Copyrighted":{"source":"commons"}`, "conflicting-license", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row := snapshotFixture(t, fmt.Sprintf(`{"url":%q,"descriptionurl":%q,"mediatype":"AUDIO","mime":"audio/mpeg","extmetadata":{"LicenseShortName":{"value":%q},"LicenseUrl":{"value":%q}%s}}`,
				originalURL, descriptionURL, tc.short, "http://creativecommons.org"+tc.path, tc.extra))
			credit, display := assertSnapshotStatus(t, row, tc.reason)
			if tc.reason != "" {
				return
			}
			if row["description_url"] != descriptionURL || display["text"] != tc.display {
				t.Fatalf("unexpected attribution: %+v", row)
			}
			if tc.name == "custom credit" {
				wantLinks := []any{"https://commons.wikimedia.org/wiki/User:Reader"}
				if !reflect.DeepEqual(display["links"], wantLinks) || credit["creator"].(map[string]any)["text"] != "Reader" ||
					credit["source"].(map[string]any)["text"] != "Own work" ||
					credit["notices"].(map[string]any)["CopyrightNotice"].(map[string]any)["text"] != "Copyright Reader" {
					t.Fatalf("custom attribution or retained evidence incorrect: %+v", credit)
				}
			}
		})
	}
}

func TestPronunciationSnapshotPreservesOutputOnFailure(t *testing.T) {
	sourceErr := errors.New("source failed")
	for _, tc := range []struct {
		name, input string
		outcome     map[string]CommonsMetadata
	}{
		{name: "missing file", input: strings.Replace(snapshotCandidate, `"file":"old name.ogg",`, "", 1) + snapshotFooter},
		{name: "null key", input: strings.Replace(snapshotCandidate, "{", `{"key":null,`, 1) + snapshotFooter},
		{name: "missing word", input: strings.Replace(snapshotCandidate, `"word":"word"`, "", 1) + snapshotFooter},
		{name: "missing recording", input: strings.Replace(snapshotCandidate, `,"recording":{}`, "", 1) + snapshotFooter},
		{name: "wrong recording shape", input: strings.Replace(snapshotCandidate, `"recording":{}`, `"recording":[]`, 1) + snapshotFooter},
		{name: "bad JSON", input: "{\n" + snapshotFooter},
		{name: "truncated footer", input: snapshotCandidate + snapshotFooter[:len(snapshotFooter)-5]},
		{name: "missing footer", input: snapshotCandidate},
		{name: "duplicate footer", input: snapshotFooter + snapshotFooter},
		{name: "trailing candidate", input: snapshotFooter + snapshotCandidate},
		{name: "bad version", input: strings.Replace(snapshotFooter, ":1,", ":2,", 1)},
		{name: "mixed record", input: strings.Replace(snapshotFooter, "{", `{"entry":{},`, 1)},
		{name: "checksum mismatch", input: snapshotCandidate + snapshotFooter},
		{name: "source failure"}, {name: "missing outcome"},
		{name: "wrong key", outcome: map[string]CommonsMetadata{"extra": {Title: "File:Extra.ogg", UnavailableReason: "missing"}}},
		{name: "canceled"}, {name: "existing output"}, {name: "concurrent output"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := tc.input
			if input == "" {
				input = snapshotCandidate + snapshotFooter
			}
			opts := pronunciationOptions(t, []byte(input))
			if tc.name == "checksum mismatch" {
				sums := fmt.Sprintf("%064d  %s\n", 0, filepath.Base(opts.Input))
				if err := os.WriteFile(filepath.Join(filepath.Dir(opts.Input), "SHA256SUMS"), []byte(sums), 0600); err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			putExisting := func() {
				t.Helper()
				if err := os.WriteFile(opts.Out, []byte("keep"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if tc.name == "existing output" {
				putExisting()
			}
			source := snapshotSource(func(context.Context, []string) (map[string]CommonsMetadata, error) {
				if tc.input != "" || tc.name == "existing output" {
					t.Error("preflight failure reached Commons")
				}
				switch tc.name {
				case "source failure":
					return nil, sourceErr
				case "canceled":
					cancel()
				case "concurrent output":
					putExisting()
				default:
					return tc.outcome, nil
				}
				return map[string]CommonsMetadata{"old name.ogg": {Title: "File:Original.ogg", UnavailableReason: "missing"}}, nil
			})
			err := RunPronunciationSnapshot(ctx, opts, source)
			if err == nil || tc.name == "canceled" && !errors.Is(err, context.Canceled) ||
				tc.name == "source failure" && !errors.Is(err, sourceErr) {
				t.Fatalf("unexpected result: %v", err)
			}
			names := dirNames(t, filepath.Dir(opts.Out))
			if strings.HasSuffix(tc.name, "output") {
				got, readErr := os.ReadFile(opts.Out)
				if readErr != nil || string(got) != "keep" || len(names) != 1 {
					t.Fatalf("existing output changed: files=%v content=%q err=%v", names, got, readErr)
				}
			} else if len(names) != 0 {
				t.Fatalf("output directory holds %q", names)
			}
		})
	}
}
