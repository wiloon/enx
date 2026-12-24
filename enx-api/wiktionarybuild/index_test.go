package wiktionarybuild

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func indexReplay(t *testing.T, candidates, outcomes string, change func(*snapshotProvenance)) IndexOptions {
	t.Helper()
	dir := t.TempDir()
	opts := IndexOptions{filepath.Join(dir, "candidates"), filepath.Join(dir, "snapshot"), filepath.Join(dir, "pronunciation.db")}
	var footer snapshotProvenance
	if err := json.Unmarshal([]byte(snapshotFooter), &footer.Candidates); err != nil {
		t.Fatal(err)
	}
	candidates += snapshotFooter
	footer.Version, footer.CandidateSHA256, footer.OutcomesSHA256 = 1, fmt.Sprintf("%x", sha256.Sum256([]byte(candidates))), fmt.Sprintf("%x", sha256.Sum256([]byte(outcomes)))
	if change != nil {
		change(&footer)
	}
	trailer, err := json.Marshal(footer)
	if err != nil {
		t.Fatal(err)
	}
	for path, data := range map[string]string{opts.Candidates: candidates, opts.Snapshot: outcomes + string(trailer) + "\n"} {
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return opts
}

func TestPronunciationIndexReplay(t *testing.T) {
	const missing = "{\"file\":\"old name.ogg\",\"title\":\"File:Old name.ogg\",\"status\":\"missing\",\"reason\":\"missing\"}\n"
	for _, tt := range []struct {
		name, outcomes string
		change         func(*snapshotProvenance)
		want           string
	}{
		{"omitted", "", nil, "missing outcomes"},
		{"duplicate", missing + missing, nil, "duplicate outcome"},
		{"extra", missing + strings.Replace(missing, "old name.ogg", "extra.ogg", 1), nil, "extra outcome"},
		{"malformed", strings.Replace(missing, "\"missing\"}", "\"bogus\"}", 1), nil, "invalid outcome"},
		{"provenance", missing, func(p *snapshotProvenance) { p.Candidates.SourceDate = "2025-01-01" }, "candidate provenance"},
		{"candidate bytes", missing, func(p *snapshotProvenance) { p.CandidateSHA256 = p.OutcomesSHA256 }, "candidate_sha256"},
		{"outcome bytes", missing, func(p *snapshotProvenance) { p.OutcomesSHA256 = p.CandidateSHA256 }, "outcomes_sha256"},
		{"version", missing, func(p *snapshotProvenance) { p.Version++ }, "snapshot version"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			opts := indexReplay(t, snapshotCandidate, tt.outcomes, tt.change)
			if err := RunPronunciationIndex(context.Background(), opts); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("build = %v, want %q", err, tt.want)
			}
			if names := dirNames(t, filepath.Dir(opts.Out)); strings.Join(names, ",") != "candidates,snapshot" {
				t.Fatalf("failed replay left files: %v", names)
			}
		})
	}
}

func runBuildCommand(args ...string) (string, error) {
	cmd := exec.Command("go", append([]string{"run"}, args...)...)
	cmd.Dir = ".."
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func TestLegacyPronunciationCommands(t *testing.T) {
	t.Run("pronunciation-only", func(t *testing.T) {
		input := gzipped(t, []byte(`{"lang_code":"en","word":"dog","sounds":[{"audio":"dog.ogg"}]}`))
		opts := pronunciationOptions(t, input)
		if out, err := runBuildCommand("./cmd/wiktionary-build", "-pronunciation-only",
			"-input="+opts.Input, "-out="+opts.Out, "-source-date="+opts.SourceDate); err != nil {
			t.Fatalf("extract candidates: %v\n%s", err, out)
		}
		got, err := os.ReadFile(opts.Out)
		if err != nil {
			t.Fatal(err)
		}
		want := fmt.Sprintf(`{"key":"dog","file":"dog.ogg","entry":{"word":"dog"},"recording":{"audio":"dog.ogg"}}
{"format_version":1,"source_date":"2026-10-30","input_sha256":"%x"}
`, sha256.Sum256(input))
		if string(got) != want {
			t.Fatalf("candidate JSONL = %s, want %s", got, want)
		}
	})
	t.Run("pronunciation-snapshot", func(t *testing.T) {
		// A footer-only candidate stream requires no Commons requests.
		dir := t.TempDir()
		input, output := filepath.Join(dir, "empty candidates.jsonl"), filepath.Join(dir, "empty snapshot.jsonl")
		if err := os.WriteFile(input, []byte(snapshotFooter), 0o600); err != nil {
			t.Fatal(err)
		}
		if out, err := runBuildCommand("./cmd/wiktionary-build", "-pronunciation-snapshot",
			"-input="+input, "-out="+output); err != nil {
			t.Fatalf("prepare snapshot: %v\n%s", err, out)
		}
		got, err := os.ReadFile(output)
		if err != nil {
			t.Fatal(err)
		}
		want := fmt.Sprintf(`{"format_version":1,"candidate_provenance":%s,"candidate_sha256":"%x","outcomes_sha256":"%x"}`+"\n",
			strings.TrimSpace(snapshotFooter), sha256.Sum256([]byte(snapshotFooter)), sha256.Sum256(nil))
		if string(got) != want {
			t.Fatalf("snapshot JSONL = %s, want %s", got, want)
		}
	})
}

func TestPronunciationIndexCommands(t *testing.T) {
	var candidates, outcomes strings.Builder
	for i, file := range []string{"lead-us", "alias", "lead-uk", "went", "dog", "uncertain", "read", "missing", "unsupported"} {
		key := []string{"lead", "lead", "lead", "went", "dog's", "", "read", "running", "runs"}[i]
		ipa := []string{"/lɛd/", "/lɛd/", "/liːd/", "/wɛnt/", "/dɒɡz/", "", "/riːd/", "", ""}[i]
		word, local := key, ""
		switch file {
		case "went":
			word, local = "go", `,"form":"went"`
		case "uncertain":
			word, local = "go", `,"form":""`
		case "lead-us", "alias":
			local = `,"tags":["US"]`
		case "lead-uk":
			local = `,"tags":["UK"]`
		}
		line := fmt.Sprintf(`{"file":%q,"key":%q,"entry":{"word":%q,"pos":"verb"},"recording":{"ipa":%q%s}}`+"\n", file, key, word, ipa, local)
		candidates.WriteString(line)
		if file == "read" {
			candidates.WriteString(strings.Replace(line, "/riːd/", "/rɛd/", 1))
		}
		if file == "lead-us" {
			candidates.WriteString(line)
		}
		row := snapshotOutcome{File: file, Title: "File:" + file, PageID: int64(i + 1), Status: "available",
			URL: originalURL, Format: "ogg", DescriptionURL: descriptionURL, License: "CC0-1.0",
			LicenseURL: "https://creativecommons.org/publicdomain/zero/1.0/", Credit: &snapshotCredit{}}
		switch file {
		case "lead-us", "alias":
			row.PageID, row.Title = 1, "File:lead-us"
			row.License, row.LicenseURL = "CC-BY-4.0", "https://creativecommons.org/licenses/by/4.0/"
			row.Credit.Display = creditText{Text: "Reader", Links: []string{"https://commons.wikimedia.org/wiki/User:Reader"}}
		case "missing", "unsupported":
			row = snapshotOutcome{File: file, Title: row.Title, Status: "missing", Reason: "missing"}
			if file == "unsupported" {
				row.PageID, row.Status, row.Reason = 9, "unsupported", "unsupported-format"
			}
		}
		if err := json.NewEncoder(&outcomes).Encode(row); err != nil {
			t.Fatal(err)
		}
	}
	opts := indexReplay(t, candidates.String(), outcomes.String(), nil)
	build := []string{"./cmd/pronunciation-build", "-candidates=" + opts.Candidates, "-snapshot=" + opts.Snapshot, "-out=" + opts.Out}
	check := []string{"./cmd/pronunciation-check", "-file=" + opts.Out, "-show-evidence"}
	if out, err := runBuildCommand(build...); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	out, err := runBuildCommand(check...)
	if err != nil {
		t.Fatalf("check: %v\n%s", err, out)
	}
	for _, want := range []string{
		"coverage: 3/10", "sample recordings: 4", "eligible recordings: 4", "artifact bytes: ",
		"lead: 2", "went: 1", "dog’s: 1", "read: unavailable", "dog: unavailable", "go: unavailable",
		`"page_id":1`, `"title":"File:lead-us"`, `"file":"alias"`, `"display":{"text":"Reader","links":["https://commons.wikimedia.org/wiki/User:Reader"]}`,
		`"entry":{"word":"lead","pos":"verb"}`, `"recording":{"ipa":"/lɛd/","tags":["US"]}`, `"recording":{"ipa":"/liːd/","tags":["UK"]}`,
	} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in %s", want, out)
		}
	}
	if strings.Count(out, `"file":"lead-us"`) != 1 || strings.Contains(out, `"file":"uncertain"`) {
		t.Fatalf("duplicate or keyless evidence: %s", out)
	}
	if err := os.WriteFile(opts.Snapshot, []byte("invalid"), 0o600); err != nil {
		t.Fatal(err)
	}
	if msg, err := runBuildCommand(build...); err == nil || !strings.Contains(msg, "already exists") {
		t.Fatalf("second build: %v, %s", err, msg)
	}
	if msg, err := runBuildCommand(append(build[:len(build)-1], "-out="+opts.Out+".bad")...); err == nil || !strings.Contains(msg, "invalid character") {
		t.Fatalf("malformed snapshot: %v, %s", err, msg)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := RunPronunciationIndex(ctx, opts); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled build: %v", err)
	}
	if after, err := runBuildCommand(check...); err != nil || after != out {
		t.Fatalf("failed or canceled build changed the artifact: %v\n%s", err, after)
	}
	if names := dirNames(t, filepath.Dir(opts.Out)); strings.Join(names, ",") != "candidates,pronunciation.db,snapshot" {
		t.Fatalf("existing output check left temporary files: %v", names)
	}
	original, err := os.ReadFile(opts.Out)
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []struct{ name, sql, want string }{
		{"schema", `UPDATE meta SET value='2' WHERE key='schema_version'`, "incompatible"},
		{"media", `UPDATE recordings SET commons=json_set(commons,'$.url','https://example.com/a.ogg')`, "invalid stored"},
		{"credit", `UPDATE recordings SET commons=json_set(commons,'$.credit.display.text','') WHERE page_id=1`, "invalid stored"},
		{"missing index", `DROP INDEX pronunciation_lookup`, "incompatible schema pronunciation_lookup"},
		{"wrong index columns", `DROP INDEX pronunciation_lookup; CREATE UNIQUE INDEX pronunciation_lookup ON evidence(page_id, key, candidate)`, "incompatible schema pronunciation_lookup"},
		{"nonunique index", `DROP INDEX pronunciation_lookup; CREATE INDEX pronunciation_lookup ON evidence(key, page_id, candidate)`, "incompatible schema pronunciation_lookup"},
		{"partial index", `DROP INDEX pronunciation_lookup; CREATE UNIQUE INDEX pronunciation_lookup ON evidence(key, page_id, candidate) WHERE key != ''`, "incompatible schema pronunciation_lookup"},
		{"table definition", `ALTER TABLE evidence ADD COLUMN extra TEXT`, "incompatible schema evidence"},
		{"invalid evidence JSON", `INSERT INTO evidence VALUES ('other', 1, '{')`, "invalid stored evidence"},
		{"missing entry context", `INSERT INTO evidence VALUES ('other', 1, '{"key":"other","file":"lead-us","recording":{}}')`, "invalid stored evidence"},
		{"mismatched evidence key", `INSERT INTO evidence SELECT 'other', page_id, candidate FROM evidence WHERE key='went'`, "invalid stored evidence"},
		{"noncanonical evidence key", `INSERT INTO evidence SELECT 'OTHER', page_id, json_set(candidate, '$.key', 'OTHER') FROM evidence WHERE key='went'`, "invalid stored evidence"},
		{"orphan evidence", `INSERT INTO evidence SELECT 'other', 999, json_set(candidate, '$.key', 'other') FROM evidence WHERE key='went'`, "missing Commons recording 999"},
		{"orphan recording", `DELETE FROM evidence WHERE key='went'`, "no evidence for Commons recording 4"},
		{"file on multiple pages", `INSERT INTO evidence SELECT 'other', 1, json_set(candidate, '$.key', 'other') FROM evidence WHERE key='went'`, "multiple Commons pages"},
		{"conflicting evidence", `INSERT INTO evidence SELECT key, page_id, json_set(candidate, '$.recording.ipa', '/different/') FROM evidence WHERE key='went'`, "conflicting stored evidence"},
	} {
		t.Run(bad.name, func(t *testing.T) {
			if err := os.WriteFile(opts.Out, original, 0o600); err != nil {
				t.Fatal(err)
			}
			db, err := sql.Open("sqlite", opts.Out)
			if err != nil {
				t.Fatal(err)
			}
			_, err = db.Exec(bad.sql)
			if err := errors.Join(err, db.Close()); err != nil {
				t.Fatal(err)
			}
			if msg, err := runBuildCommand(check[:len(check)-1]...); err == nil || !strings.Contains(msg, bad.want) {
				t.Fatalf("check = %v, %s, want %q", err, msg, bad.want)
			}
		})
	}
}

type cancelWithStagedIndex struct {
	context.Context
	pattern string
	cancel  context.CancelFunc
}

func (c cancelWithStagedIndex) Err() error {
	if paths, _ := filepath.Glob(c.pattern); len(paths) > 0 {
		c.cancel()
	}
	return c.Context.Err()
}

func TestPronunciationIndexCancelDuringReplay(t *testing.T) {
	opts := indexReplay(t, "", "", nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := RunPronunciationIndex(cancelWithStagedIndex{ctx, filepath.Join(filepath.Dir(opts.Out), ".*.tmp"), cancel}, opts); !errors.Is(err, context.Canceled) {
		t.Fatalf("build = %v, want cancellation after staging", err)
	}
	if names := dirNames(t, filepath.Dir(opts.Out)); strings.Join(names, ",") != "candidates,snapshot" {
		t.Fatalf("canceled build left files: %v", names)
	}
}
