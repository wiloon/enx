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

// fixtureLines reads testdata/fixture.jsonl, a small Wiktionary input shaped
// like the real cases of ADR-098 Decision 5: a form explained by its lemma
// (was, ran), a form that keeps its own senses and links to its lemma (left,
// saw), and plain words. Headword and lemma glosses differ on purpose.
func fixtureLines(t testing.TB) []string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "fixture.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(data)), "\n")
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
	return wiktionarytest.CreateWithECDICT(t, fixtureECDICT(), fixtureLines(t)...)
}

// fixtureExpectations is the production rule set with the fixture's small
// words and floors.
func fixtureExpectations() Expectations {
	return Expectations{
		Words: []WordExpectation{
			{Word: "run", BothIPA: true, NoNote: true},
			{Word: "get", NoNote: true},
			{Word: "was", Note: "past tense of be", Lemma: "be", Senses: SensesOfLemma},
			{Word: "ran", Note: "past tense of run", Lemma: "run", Senses: SensesOfLemma},
			{Word: "left", Note: "also past tense of leave", Lemma: "leave", Senses: SensesOwn},
			{Word: "saw", Note: "also past tense of see", Lemma: "see", Senses: SensesOwn},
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
		{Word: "ran", NoNote: true},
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
		`word "left": lemma note "also past tense of leave", want "past tense of leave"`,
		`word "ran": lemma note "past tense of run", want ""`,
		`word "ran": lemma "run", want ""`)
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

func TestSensesComeFromTheExpectedWord(t *testing.T) {
	file := fixtureFile(t)
	exp := Expectations{Words: []WordExpectation{
		{Word: "was", Note: "past tense of be", Lemma: "be", Senses: SensesOwn},
		{Word: "ran", Note: "past tense of run", Lemma: "run", Senses: SensesOwn},
		{Word: "left", Note: "also past tense of leave", Lemma: "leave", Senses: SensesOfLemma},
		{Word: "saw", Note: "also past tense of see", Lemma: "see", Senses: SensesOfLemma},
		{Word: "Tokyo", Senses: SensesOfLemma},
	}}
	code, _, stderr := runCheck(t, exp, "-file", file)
	if code != 1 {
		t.Fatalf("code %d, want 1", code)
	}
	wantContains(t, "stderr", stderr,
		`word "was": senses are those of lemma "be", want its own`,
		`word "ran": senses are those of lemma "run", want its own`,
		`word "left": senses are its own, want those of lemma "leave"`,
		`word "saw": senses are its own, want those of lemma "see"`,
		`word "Tokyo": no lemma to take senses from`)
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

func TestAMalformedCountIsReportedNotTreatedAsAbsent(t *testing.T) {
	good := fixtureFile(t)
	t.Run("previous", func(t *testing.T) {
		previous := copyOf(t, good, "wiktionary-2026-10-30_r1.db")
		execSQL(t, previous, `UPDATE meta SET value = 'many' WHERE key = 'entries_rows'`)
		code, stdout, stderr := runCheck(t, Expectations{}, "-file", good, "-previous", previous)
		if code != 2 {
			t.Fatalf("code %d, want 2; stderr %s", code, stderr)
		}
		wantContains(t, "stderr", stderr, previous, "entries_rows", `"many"`)
		if strings.Contains(stdout, "entries_rows") {
			t.Errorf("a count that could not be read was compared:\n%s", stdout)
		}
		wantContains(t, "stdout", stdout, "senses_rows: ")
	})
	t.Run("key with a space, malformed only in previous", func(t *testing.T) {
		current := copyOf(t, good, "wiktionary-2026-10-30_r2.db")
		previous := copyOf(t, good, "wiktionary-2026-10-30_r1.db")
		execSQL(t, current, `INSERT INTO meta (key, value) VALUES ('custom count_rows', '5')`)
		execSQL(t, previous, `INSERT INTO meta (key, value) VALUES ('custom count_rows', 'many')`)
		code, stdout, stderr := runCheck(t, Expectations{}, "-file", current, "-previous", previous)
		if code != 2 {
			t.Fatalf("code %d, want 2; stderr %s", code, stderr)
		}
		wantContains(t, "stderr", stderr, previous, "custom count_rows")
		if strings.Contains(stdout, "custom count_rows") {
			t.Errorf("a count that could not be read was compared:\n%s", stdout)
		}
	})
	t.Run("current", func(t *testing.T) {
		current := copyOf(t, good, "wiktionary-2026-10-30_r2.db")
		execSQL(t, current, `UPDATE meta SET value = '' WHERE key = 'examples_rows'`)
		code, stdout, stderr := runCheck(t, Expectations{}, "-file", current, "-previous", good)
		if code != 2 {
			t.Fatalf("code %d, want 2; stderr %s", code, stderr)
		}
		wantContains(t, "stderr", stderr, current, "examples_rows")
		if strings.Contains(stdout, "examples_rows") {
			t.Errorf("a count that could not be read was compared:\n%s", stdout)
		}
	})
}

func TestAnUnusableAdapterOrMetaReadDoesNotHideTheRest(t *testing.T) {
	good := fixtureFile(t)
	t.Run("unsupported schema still compares counts", func(t *testing.T) {
		current := copyOf(t, good, "wiktionary-2026-10-30_r2.db")
		execSQL(t, current,
			`UPDATE meta SET value = '9' WHERE key = 'schema_version'`,
			`UPDATE senses SET gloss = ' ' WHERE id = 1`)
		previous := copyOf(t, good, "wiktionary-2026-10-30_r1.db")
		execSQL(t, previous, `UPDATE meta SET value = '1000' WHERE key = 'entries_rows'`)
		code, stdout, stderr := runCheck(t, fixtureExpectations(), "-file", current, "-previous", previous)
		if code != 2 {
			t.Fatalf("code %d, want 2; stderr %s", code, stderr)
		}
		wantContains(t, "stdout", stdout, "entries_rows: 1000 → 13")
		wantContains(t, "stderr", stderr, current, "schema_version", "glosses: 1 blank rows", "entries_rows fell")
		if n := strings.Count(stderr, "schema_version"); n != 1 {
			t.Errorf("%d schema diagnostics, want 1:\n%s", n, stderr)
		}
		if strings.Contains(stderr, "word ") {
			t.Errorf("words were checked through a rejected adapter:\n%s", stderr)
		}
	})
	t.Run("unreadable meta still checks words and scans", func(t *testing.T) {
		file := copyOf(t, good, "wiktionary-2026-10-30.db")
		execSQL(t, file,
			`CREATE TABLE meta2 (key TEXT, value TEXT)`,
			`INSERT INTO meta2 SELECT key, value FROM meta`,
			`INSERT INTO meta2 VALUES ('broken', NULL)`,
			`DROP TABLE meta`,
			`ALTER TABLE meta2 RENAME TO meta`,
			`UPDATE senses SET gloss = ' ' WHERE id = 1`)
		exp := Expectations{Words: []WordExpectation{{Word: "absent"}}}
		code, _, stderr := runCheck(t, exp, "-file", file)
		if code != 2 {
			t.Fatalf("code %d, want 2; stderr %s", code, stderr)
		}
		wantContains(t, "stderr", stderr, file, `word "absent": no senses`, "glosses: 1 blank rows")
	})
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
		{Word: "was", Note: "past tense of be", Lemma: "be", Senses: SensesOfLemma},
		{Word: "ran", Note: "past tense of run", Lemma: "run", Senses: SensesOfLemma},
		{Word: "left", Note: "also past tense of leave", Lemma: "leave", Senses: SensesOwn},
		{Word: "saw", Note: "also past tense of see", Lemma: "see", Senses: SensesOwn},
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
	if code, _, stderr := runCheck(t, fixtureExpectations(), "-file", file); code != 0 {
		t.Fatalf("code %d; stderr %s", code, stderr)
	}
	after, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Error("the check changed the file")
	}
	entries, err := os.ReadDir(filepath.Dir(file))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), "-journal") || strings.HasSuffix(e.Name(), "-wal") {
			t.Errorf("left %s behind", e.Name())
		}
	}
	// The connection the command opens refuses writes.
	db, err := openSQL(context.Background(), file)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`INSERT INTO meta VALUES ('x', 'y')`); err == nil {
		t.Error("a write through the command's connection succeeded")
	}
	if _, err := db.Exec(`CREATE TABLE intruder (a)`); err == nil {
		t.Error("a schema change through the command's connection succeeded")
	}
}
