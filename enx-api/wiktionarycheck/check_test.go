package wiktionarycheck

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"enx-api/ecdict/ecdicttest"
	"enx-api/wiktionarybuild/wiktionarytest"

	_ "github.com/glebarez/go-sqlite"
)

// fixtureLines is a small Wiktionary input shaped like the real cases of
// ADR-098 Decision 5: a form explained by its lemma (was, ran), a form that
// keeps its own senses and links to its lemma (left, saw), and plain words.
func fixtureLines() []string {
	return []string{
		`{"word":"run","lang_code":"en","pos":"verb","senses":[{"glosses":["To move fast."]}],"sounds":[{"ipa":"/rʌn-us/","tags":["US"]},{"ipa":"/rʌn-uk/","tags":["UK"]}],"forms":[{"form":"ran","tags":["past"]}]}`,
		`{"word":"get","lang_code":"en","pos":"verb","senses":[{"glosses":["To obtain."]}]}`,
		`{"word":"be","lang_code":"en","pos":"verb","senses":[{"glosses":["To exist."]}],"forms":[{"form":"was","tags":["past"]}]}`,
		`{"word":"was","lang_code":"en","pos":"noun","senses":[{"glosses":["Own was gloss."]}]}`,
		`{"word":"leave","lang_code":"en","pos":"verb","senses":[{"glosses":["To depart."]}],"forms":[{"form":"left","tags":["past"]}]}`,
		`{"word":"left","lang_code":"en","pos":"adj","senses":[{"glosses":["Opposite of right."]}]}`,
		`{"word":"see","lang_code":"en","pos":"verb","senses":[{"glosses":["To look."]}],"forms":[{"form":"saw","tags":["past"]}]}`,
		`{"word":"saw","lang_code":"en","pos":"noun","senses":[{"glosses":["A cutting tool."]}]}`,
		`{"word":"Tokyo","lang_code":"en","pos":"name","senses":[{"glosses":["A city."]}]}`,
		`{"word":"multi","lang_code":"en","pos":"verb","senses":[{"glosses":["v1"],"examples":[{"text":"He v1ed."}]},{"glosses":["v2"]},{"glosses":["v3"]}]}`,
		`{"word":"multi","lang_code":"en","pos":"noun","senses":[{"glosses":["n1"]}]}`,
		`{"word":"multi","lang_code":"en","pos":"adj","senses":[{"glosses":["a1"]},{"glosses":["a2"]},{"glosses":["a3"]}]}`,
		`{"word":"multi","lang_code":"en","pos":"adv","senses":[{"glosses":["d1"]},{"glosses":["d2"]},{"glosses":["d3"]}]}`,
	}
}

func fixtureECDICT() []ecdicttest.Row {
	return []ecdicttest.Row{
		{Word: "was", Translation: "be的过去式", Exchange: "0:be/1:p"},
		{Word: "left", Exchange: "1:pd/0:leave"},
		{Word: "saw", Exchange: "0:see/1:p"},
	}
}

func fixtureFile(t testing.TB) string {
	t.Helper()
	return wiktionarytest.CreateWithECDICT(t, fixtureECDICT(), fixtureLines()...)
}

// fixtureExpectations is the production rule set with the fixture's small
// words and floors.
func fixtureExpectations() Expectations {
	return Expectations{
		Words: []WordExpectation{
			{Word: "run", BothIPA: true, NoNote: true},
			{Word: "get", NoNote: true},
			{Word: "was", Note: "past tense of be", Lemma: "be"},
			{Word: "ran", Note: "past tense of run", Lemma: "run"},
			{Word: "left", Note: "also past tense of leave", Lemma: "leave"},
			{Word: "saw", Note: "also past tense of see", Lemma: "see"},
			{Word: "Tokyo"},
		},
		Floors: []Floor{{"entries_rows", 5}, {"senses_rows", 5}, {"forms_rows", 2}},
	}
}

func execSQL(t testing.TB, path string, stmts ...string) {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			t.Fatalf("%s: %v", s, err)
		}
	}
}

// copyOf copies the file under name into a new directory, to be mutated.
func copyOf(t testing.TB, path, name string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(out, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return out
}

func runCheck(t testing.TB, exp Expectations, args ...string) (code int, stdout, stderr string) {
	t.Helper()
	var out, errw bytes.Buffer
	code = check(context.Background(), args, &out, &errw, exp)
	return code, out.String(), errw.String()
}

func wantContains(t testing.TB, what, got string, wants ...string) {
	t.Helper()
	for _, w := range wants {
		if !strings.Contains(got, w) {
			t.Errorf("%s lacks %q:\n%s", what, w, got)
		}
	}
}

func TestACorrectFilePassesTheCheck(t *testing.T) {
	code, stdout, stderr := runCheck(t, fixtureExpectations(), "-file", fixtureFile(t))
	if code != 0 || stderr != "" || stdout != "" {
		t.Fatalf("code %d, stdout %q, stderr %q; want 0 and no output", code, stdout, stderr)
	}
}

func TestWordRulesNameEachFailedExpectation(t *testing.T) {
	file := fixtureFile(t)
	exp := Expectations{Words: []WordExpectation{
		{Word: "absent"},
		{Word: "was", Note: "past tense of be", Lemma: "wrong"},
		{Word: "run", Note: "oops"},
		{Word: "get", NoNote: true, BothIPA: true},
		{Word: "left", Note: "past tense of leave", Lemma: "leave"},
	}}
	code, _, stderr := runCheck(t, exp, "-file", file)
	if code != 1 {
		t.Fatalf("code %d, want 1", code)
	}
	wantContains(t, "stderr", stderr,
		`word "absent": no senses`,
		`word "was": lemma "be", want "wrong"`,
		`word "run": lemma note "", want "oops"`,
		`word "get": missing US IPA`,
		`word "get": missing UK IPA`,
		`word "left": lemma note "also past tense of leave", want "past tense of leave"`)
	if strings.Contains(stderr, `word "run": missing`) {
		t.Errorf("run has both IPA and was not checked for them:\n%s", stderr)
	}
}

func TestAFormTakesItsLemmasSensesAndAnAlsoFormKeepsItsOwn(t *testing.T) {
	var out, errw bytes.Buffer
	code := spotcheck(context.Background(), []string{"-file", fixtureFile(t), "-words", "was,ran,left,saw"}, &out, &errw, nil)
	if code != 0 {
		t.Fatalf("code %d: %s", code, errw.String())
	}
	got := out.String()
	wantContains(t, "stdout", got,
		"### was\nIPA US \"\" · UK \"\" · note: past tense of be\nPopover:\n  - (verb) To exist.\n",
		"### ran\nIPA US \"\" · UK \"\" · note: past tense of run\nPopover:\n  - (verb) To move fast.\n",
		"### left\nIPA US \"\" · UK \"\" · note: also past tense of leave\nPopover:\n  - (adj) Opposite of right.\n",
		"### saw\nIPA US \"\" · UK \"\" · note: also past tense of see\nPopover:\n  - (noun) A cutting tool.\n")
	if strings.Contains(got, "Own was gloss.") {
		t.Errorf("was shows its own sense, not be's:\n%s", got)
	}
}

func TestMetadataIsComparedWithTheBuilder(t *testing.T) {
	tests := []struct {
		name, stmt, file, want string
	}{
		{"builder", `UPDATE meta SET value = '2' WHERE key = 'builder_version'`, "wiktionary-2026-10-30.db", `meta builder_version: "2", want "3"`},
		{"date", ``, "wiktionary-2026-10-31_r2.db", `meta source_date: "2026-10-30", but the file name says 2026-10-31`},
		{"badname", ``, "other.db", `meta source_date: the file name other.db is not wiktionary-<source_date>[_rN].db`},
		{"licence", `UPDATE meta SET value = ' ' WHERE key = 'licence'`, "wiktionary-2026-10-30.db", `meta licence: blank`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			file := copyOf(t, fixtureFile(t), tc.file)
			if tc.stmt != "" {
				execSQL(t, file, tc.stmt)
			}
			code, _, stderr := runCheck(t, Expectations{}, "-file", file)
			if code != 1 {
				t.Fatalf("code %d, want 1; stderr %s", code, stderr)
			}
			wantContains(t, "stderr", stderr, tc.want)
		})
	}
}

func TestACountAtOrBelowItsFloorFails(t *testing.T) {
	file := fixtureFile(t)
	execSQL(t, file, `UPDATE meta SET value = '7' WHERE key = 'entries_rows'`)
	code, _, stderr := runCheck(t, Expectations{Floors: []Floor{{"entries_rows", 7}, {"senses_rows", 1}}}, "-file", file)
	if code != 1 {
		t.Fatalf("code %d, want 1", code)
	}
	wantContains(t, "stderr", stderr, "count entries_rows: 7 is not above its floor 7")
	if strings.Contains(stderr, "senses_rows") {
		t.Errorf("senses_rows is above its floor:\n%s", stderr)
	}
}

func TestWholeFileScansReportTotalsAndBoundedSamples(t *testing.T) {
	file := fixtureFile(t)
	stmts := []string{
		`INSERT INTO senses (entry_id, idx, gloss, tags) VALUES (1, 90, '', '')`,
		`INSERT INTO senses (entry_id, idx, gloss, tags) VALUES (1, 91, char(9) || char(10), '')`,
	}
	for i := range 12 {
		stmts = append(stmts, fmt.Sprintf(`INSERT INTO examples (sense_id, idx, text) VALUES (1, %d, 'Near-synonyms: x%d')`, 50+i, i))
	}
	execSQL(t, file, stmts...)
	code, _, stderr := runCheck(t, Expectations{}, "-file", file)
	if code != 1 {
		t.Fatalf("code %d, want 1", code)
	}
	wantContains(t, "stderr", stderr, "examples: 12 rows fail IsSentence", "glosses: 2 blank rows", `"Near-synonyms: x0"`, `"\t\n"`)
	if n := strings.Count(stderr, "rowid "); n != 10 {
		t.Errorf("%d example samples, want 10:\n%s", n, stderr)
	}
	if strings.Contains(stderr, `"Near-synonyms: x11"`) {
		t.Errorf("sample goes past 10:\n%s", stderr)
	}
}

func TestComparisonPrintsTheTableAndGuardsTheMainCounts(t *testing.T) {
	previous := copyOf(t, fixtureFile(t), "wiktionary-2026-10-30_r1.db")
	execSQL(t, previous,
		`UPDATE meta SET value = '2' WHERE key = 'builder_version'`,
		`UPDATE meta SET value = '100' WHERE key = 'entries_rows'`,
		`UPDATE meta SET value = '100' WHERE key = 'examples_rows'`,
		`UPDATE meta SET value = '0' WHERE key = 'lemma_also_rows'`,
		`DELETE FROM meta WHERE key = 'form_ipa_rows'`,
		`INSERT INTO meta VALUES ('retired_rows', '4')`)
	current := copyOf(t, fixtureFile(t), "wiktionary-2026-10-30_r2.db")

	args := []string{"-file", current, "-previous", previous}
	code, stdout, stderr := runCheck(t, Expectations{}, args...)
	if code != 1 {
		t.Fatalf("code %d, want 1", code)
	}
	wantContains(t, "stdout", stdout,
		"entries_rows: 100 → 13 (-87.0%)",
		"examples_rows: 100 → 1 (-99.0%)",
		"lemma_also_rows: 0 → 2 (percentage unavailable)",
		"form_ipa_rows: added (",
		"retired_rows: removed (was 4)")
	wantContains(t, "stderr", stderr, "entries_rows fell 87.0% (100 → 13), more than 10%")
	if strings.Contains(stderr, "examples_rows") || strings.Contains(stderr, "retired_rows") || strings.Contains(stderr, "lemma_also_rows") {
		t.Errorf("report-only counts failed the check:\n%s", stderr)
	}

	code, stdout, stderr = runCheck(t, Expectations{}, append(args, "-expect-change")...)
	if code != 0 || stderr != "" {
		t.Fatalf("with -expect-change: code %d, stderr %q; want 0", code, stderr)
	}
	wantContains(t, "stdout", stdout, "entries_rows: 100 → 13")
}

func TestAZeroBaselinePrintsZeroPercentWhenBothAreZero(t *testing.T) {
	previous := copyOf(t, fixtureFile(t), "wiktionary-2026-10-30_r1.db")
	execSQL(t, previous, `UPDATE meta SET value = '0' WHERE key = 'forms_dropped_missing_lemma'`)
	_, stdout, _ := runCheck(t, Expectations{}, "-file", fixtureFile(t), "-previous", previous)
	wantContains(t, "stdout", stdout, "forms_dropped_missing_lemma: 0 → 0 (0%)")
}

func TestUsageAndFileErrorsReturnTwo(t *testing.T) {
	good := fixtureFile(t)
	missing := filepath.Join(t.TempDir(), "absent.db")
	notDB := filepath.Join(t.TempDir(), "junk.db")
	if err := os.WriteFile(notDB, []byte("not a database at all"), 0o600); err != nil {
		t.Fatal(err)
	}
	badSchema := copyOf(t, good, "wiktionary-2026-10-30.db")
	execSQL(t, badSchema, `UPDATE meta SET value = '9' WHERE key = 'schema_version'`)

	tests := []struct {
		name  string
		args  []string
		wants []string
	}{
		{"no file", nil, []string{"-file is required"}},
		{"unknown flag", []string{"-nope"}, []string{"flag provided but not defined"}},
		{"missing file", []string{"-file", missing}, []string{missing}},
		{"junk file", []string{"-file", notDB}, []string{notDB}},
		{"schema", []string{"-file", badSchema}, []string{badSchema, "schema_version"}},
		{"previous unusable", []string{"-file", good, "-previous", missing}, []string{missing}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			code, _, stderr := runCheck(t, fixtureExpectations(), tc.args...)
			if code != 2 {
				t.Fatalf("code %d, want 2; stderr %s", code, stderr)
			}
			wantContains(t, "stderr", stderr, tc.wants...)
		})
	}

	t.Run("the missing file stays absent", func(t *testing.T) {
		if _, err := os.Stat(missing); !os.IsNotExist(err) {
			t.Errorf("stat %s: %v, want not exist", missing, err)
		}
	})
	t.Run("schema mismatch is one diagnostic", func(t *testing.T) {
		_, _, stderr := runCheck(t, fixtureExpectations(), "-file", badSchema)
		if n := strings.Count(strings.TrimSpace(stderr), "\n") + 1; n != 1 {
			t.Errorf("%d lines, want 1:\n%s", n, stderr)
		}
	})
	t.Run("an unusable previous still reports failures", func(t *testing.T) {
		exp := Expectations{Words: []WordExpectation{{Word: "absent"}}}
		code, _, stderr := runCheck(t, exp, "-file", good, "-previous", missing)
		if code != 2 {
			t.Fatalf("code %d, want 2", code)
		}
		wantContains(t, "stderr", stderr, missing, `word "absent": no senses`)
	})
}

func TestTheProductionDefaultsMatchTheIssue(t *testing.T) {
	exp := DefaultExpectations()
	want := []WordExpectation{
		{Word: "run", BothIPA: true, NoNote: true},
		{Word: "get", NoNote: true},
		{Word: "selfie"},
		{Word: "serendipity"},
		{Word: "kick the bucket"},
		{Word: "Tokyo"},
		{Word: "was", Note: "past tense of be", Lemma: "be"},
		{Word: "ran", Note: "past tense of run", Lemma: "run"},
		{Word: "left", Note: "also past tense of leave", Lemma: "leave"},
		{Word: "saw", Note: "also past tense of see", Lemma: "see"},
		{Word: "don’t"},
		{Word: "don't"},
		{Word: "binge-watch"},
	}
	if len(exp.Words) != len(want) {
		t.Fatalf("%d word expectations, want %d: %+v", len(exp.Words), len(want), exp.Words)
	}
	for i, w := range want {
		if exp.Words[i] != w {
			t.Errorf("word %d = %+v, want %+v", i, exp.Words[i], w)
		}
	}
	floors := []Floor{{"entries_rows", 400000}, {"senses_rows", 500000}, {"forms_rows", 650000}}
	if fmt.Sprint(exp.Floors) != fmt.Sprint(floors) {
		t.Errorf("floors %v, want %v", exp.Floors, floors)
	}
}

func TestCheckReadsTheFileThroughAReadOnlyConnection(t *testing.T) {
	file := fixtureFile(t)
	before, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	runCheck(t, fixtureExpectations(), "-file", file)
	after, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Error("the check changed the file")
	}
	entries, _ := os.ReadDir(filepath.Dir(file))
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), "-journal") || strings.HasSuffix(e.Name(), "-wal") {
			t.Errorf("left %s behind", e.Name())
		}
	}
}
