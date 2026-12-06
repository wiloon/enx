package wiktionarycheck

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"enx-api/dictionary"
)

func runSpotcheck(t testing.TB, wrap func(Reader) Reader, args ...string) (code int, stdout, stderr string) {
	t.Helper()
	var out, errw bytes.Buffer
	code = spotcheck(context.Background(), args, &out, &errw, wrap)
	return code, out.String(), errw.String()
}

func TestSpotcheckPrintsWordsInOrderWithThePopoverAndPanelLimits(t *testing.T) {
	file := fixtureFile(t)
	code, stdout, stderr := runSpotcheck(t, nil, "-file", file, "-words", " run , multi,kick the bucket,Tokyo ")
	if code != 0 || stderr != "" {
		t.Fatalf("code %d, stderr %q", code, stderr)
	}
	want := `### run
IPA US "/rʌn-us/" · UK "/rʌn-uk/"
Popover:
  - (verb) To move fast.
Side panel:
  1. (verb) To move fast.
### multi
IPA US "" · UK ""
Popover:
  - (verb) v1
  - (verb) v2
  - (noun) n1
  - (adj) a1
Side panel:
  1. (verb) v1 — e.g. He v1ed.
  2. (verb) v2
  3. (verb) v3
  4. (noun) n1
  5. (adj) a1
  6. (adj) a2
  7. (adj) a3
  8. (adv) d1
### kick the bucket
(no definition)
### Tokyo
IPA US "" · UK ""
Popover:
  - (name) A city.
Side panel:
  1. (name) A city.
`
	if stdout != want {
		t.Errorf("stdout:\n%s\nwant:\n%s", stdout, want)
	}
}

type failingReader struct {
	Reader
	fail string
}

func (f failingReader) ReadEnglish(ctx context.Context, word string) (*dictionary.EnglishDefinition, error) {
	if word == f.fail {
		return nil, errors.New("disk on fire")
	}
	return f.Reader.ReadEnglish(ctx, word)
}

func TestASpotcheckReadErrorNamesTheWordAndTheLaterWordsStillPrint(t *testing.T) {
	wrap := func(r Reader) Reader { return failingReader{r, "get"} }
	code, stdout, stderr := runSpotcheck(t, wrap, "-file", fixtureFile(t), "-words", "run,get,Tokyo")
	if code != 2 {
		t.Fatalf("code %d, want 2", code)
	}
	wantContains(t, "stdout", stdout, "### get\n(no definition) — read error: disk on fire\n", "### Tokyo\n")
	wantContains(t, "stderr", stderr, "get: disk on fire")
}

func TestSpotcheckDefaultsToTheRunbookList(t *testing.T) {
	want := []string{"run", "get", "was", "ran", "left", "selfie", "binge-watch", "serendipity", "kick the bucket", "Tokyo", "don’t"}
	if got := DefaultWords(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("default words %q, want %q", got, want)
	}
	code, stdout, _ := runSpotcheck(t, nil, "-file", fixtureFile(t))
	if code != 0 {
		t.Fatalf("code %d", code)
	}
	var headers []string
	for _, line := range strings.Split(stdout, "\n") {
		if w, ok := strings.CutPrefix(line, "### "); ok {
			headers = append(headers, w)
		}
	}
	if strings.Join(headers, "|") != strings.Join(want, "|") {
		t.Errorf("printed %q, want %q", headers, want)
	}
}

func TestSpotcheckUsageAndFileErrorsReturnTwo(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "absent.db")
	tests := []struct {
		name  string
		args  []string
		wants []string
	}{
		{"no file", nil, []string{"-file is required"}},
		{"empty item", []string{"-file", fixtureFile(t), "-words", "run,,get"}, []string{"-words", "empty"}},
		{"missing file", []string{"-file", missing}, []string{missing}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			code, stdout, stderr := runSpotcheck(t, nil, tc.args...)
			if code != 2 || stdout != "" {
				t.Fatalf("code %d, stdout %q; want 2 and no output", code, stdout)
			}
			wantContains(t, "stderr", stderr, tc.wants...)
		})
	}
	if _, err := os.Stat(missing); !os.IsNotExist(err) {
		t.Errorf("stat %s: %v, want not exist", missing, err)
	}
}
