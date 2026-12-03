package wiktionarycheck

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"enx-api/wiktionarybuild"
)

// WordExpectation is what the file must say about one word.
type WordExpectation struct {
	Word string
	// BothIPA asks for a US and a UK IPA.
	BothIPA bool
	// NoNote asks for no lemma note and no lemma.
	NoNote bool
	// Note and Lemma, when set, are the exact lemma note and lemma.
	Note, Lemma string
}

// Floor says the meta count Key must be above Min.
type Floor struct {
	Key string
	Min int64
}

// Expectations are the word-level and count expectations. The file-wide
// metadata and scans do not vary, so they are not here.
type Expectations struct {
	Words  []WordExpectation
	Floors []Floor
}

// DefaultExpectations are the decisions of #1239, #1295 and #1318 and
// ADR-098 Decision 5. Add one whenever the owner corrects a rule.
func DefaultExpectations() Expectations {
	return Expectations{
		Words: []WordExpectation{
			{Word: "run", BothIPA: true, NoNote: true},
			{Word: "get", NoNote: true},
			{Word: "selfie"},
			{Word: "serendipity"},
			{Word: "kick the bucket"},
			{Word: "Tokyo"},
			{Word: "was", Note: "past tense of be", Lemma: "be"},
			{Word: "ran", Note: "past tense of run", Lemma: "run"},
			// "also": left keeps its own senses; the note is how Word Lookup
			// links to the base form.
			{Word: "left", Note: "also past tense of leave", Lemma: "leave"},
			{Word: "saw", Note: "also past tense of see", Lemma: "see"},
			{Word: "don’t"},
			{Word: "don't"},
			{Word: "binge-watch"},
		},
		// About half of wiktionary-2026-10-30_r3.db (entries 774,384; senses
		// 1,023,261; forms 1,336,005): they only catch a near-empty file.
		Floors: []Floor{{"entries_rows", 400_000}, {"senses_rows", 500_000}, {"forms_rows", 650_000}},
	}
}

// Check is the wiktionary-check command: it returns the exit code (0 all
// expectations pass, 1 one failed, 2 usage or a file that could not be read).
func Check(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	return check(ctx, args, stdout, stderr, DefaultExpectations())
}

const sampleLimit = 10

// guardedCounts may fall by at most maxDropPercent between two builds.
var guardedCounts = []string{"entries_rows", "senses_rows", "forms_rows"}

const maxDropPercent = 10

var fileName = regexp.MustCompile(`^wiktionary-(\d{4}-\d{2}-\d{2})(?:_r\d+)?\.db$`)

type checker struct {
	stdout, stderr io.Writer
	failed, broken bool
}

func (c *checker) fail(format string, a ...any) {
	c.failed = true
	_, _ = fmt.Fprintf(c.stderr, format+"\n", a...)
}

func (c *checker) operational(format string, a ...any) {
	c.broken = true
	_, _ = fmt.Fprintf(c.stderr, format+"\n", a...)
}

func check(ctx context.Context, args []string, stdout, stderr io.Writer, exp Expectations) int {
	set := newFlags("wiktionary-check", stderr)
	file := set.String("file", "", "the built wiktionary-<date>[_rN].db (required)")
	previous := set.String("previous", "", "an older file, compared by its meta counts")
	expectChange := set.Bool("expect-change", false, "waive the relative count drop (an intended builder rule change)")
	if err := set.Parse(args); err != nil {
		return exitOperator
	}
	if *file == "" || set.NArg() > 0 {
		_, _ = fmt.Fprintln(stderr, "wiktionary-check: -file is required, and takes no other arguments")
		set.Usage()
		return exitOperator
	}

	c := &checker{stdout: stdout, stderr: stderr}
	var current map[string]string
	if meta := c.checkFile(ctx, *file, exp); meta != nil {
		current = meta
	}
	if *previous != "" {
		old, err := readMetaFile(ctx, *previous)
		switch {
		case err != nil:
			c.operational("%s", describe(*previous, err))
		case current != nil:
			c.compare(counts(old), counts(current), *expectChange)
		}
	}
	switch {
	case c.broken:
		return exitOperator
	case c.failed:
		return exitFailed
	}
	return exitOK
}

// checkFile runs every expectation about path and returns its meta, nil when
// the file could not be opened.
func (c *checker) checkFile(ctx context.Context, path string, exp Expectations) map[string]string {
	english, closer, err := openEnglish(path)
	if err != nil {
		c.operational("%s", describe(path, err))
		return nil
	}
	defer func() { _ = closer.Close() }()
	db, err := openSQL(ctx, path)
	if err != nil {
		c.operational("%s", describe(path, err))
		return nil
	}
	defer func() { _ = db.Close() }()
	meta, err := readMeta(ctx, db)
	if err != nil {
		c.operational("%s", describe(path, err))
		return nil
	}

	c.checkMeta(path, meta)
	c.checkFloors(meta, exp.Floors)
	for _, w := range exp.Words {
		c.checkWord(ctx, english, w)
	}
	c.scan(ctx, db, path, `SELECT rowid, text FROM examples`, "examples", "rowid",
		func(text string) bool { return !wiktionarybuild.IsSentence(text) }, "rows fail IsSentence")
	c.scan(ctx, db, path, `SELECT id, gloss FROM senses`, "glosses", "id",
		func(gloss string) bool { return strings.TrimSpace(gloss) == "" }, "blank rows")
	return meta
}

func (c *checker) checkMeta(path string, meta map[string]string) {
	for _, want := range [][2]string{{"schema_version", wiktionarybuild.SchemaVersion}, {"builder_version", wiktionarybuild.BuilderVersion}} {
		if got := meta[want[0]]; got != want[1] {
			c.fail("meta %s: %q, want %q", want[0], got, want[1])
		}
	}
	base := filepath.Base(path)
	switch m := fileName.FindStringSubmatch(base); {
	case m == nil:
		c.fail("meta source_date: the file name %s is not wiktionary-<source_date>[_rN].db", base)
	case meta["source_date"] != m[1]:
		c.fail("meta source_date: %q, but the file name says %s", meta["source_date"], m[1])
	}
	if strings.TrimSpace(meta["licence"]) == "" {
		c.fail("meta licence: blank")
	}
}

func (c *checker) checkFloors(meta map[string]string, floors []Floor) {
	for _, f := range floors {
		n, err := strconv.ParseInt(meta[f.Key], 10, 64)
		switch {
		case err != nil:
			c.fail("count %s: meta has %q, not a number", f.Key, meta[f.Key])
		case n <= f.Min:
			c.fail("count %s: %d is not above its floor %d", f.Key, n, f.Min)
		}
	}
}

func (c *checker) checkWord(ctx context.Context, english Reader, w WordExpectation) {
	def, err := english.ReadEnglish(ctx, w.Word)
	if err != nil {
		c.operational("word %q: read error: %v", w.Word, err)
		return
	}
	if def == nil || len(def.Senses) == 0 {
		c.fail("word %q: no senses", w.Word)
		return
	}
	if w.BothIPA {
		if def.PronunciationUS == "" {
			c.fail("word %q: missing US IPA", w.Word)
		}
		if def.PronunciationUK == "" {
			c.fail("word %q: missing UK IPA", w.Word)
		}
	}
	if (w.NoNote || w.Note != "") && def.LemmaNote != w.Note {
		c.fail("word %q: lemma note %q, want %q", w.Word, def.LemmaNote, w.Note)
	}
	if (w.NoNote || w.Lemma != "") && def.Lemma != w.Lemma {
		c.fail("word %q: lemma %q, want %q", w.Word, def.Lemma, w.Lemma)
	}
}

// scan reads every row of query (id, text) and reports one diagnostic with the
// total and the first sampleLimit offenders; it keeps counting after that.
func (c *checker) scan(ctx context.Context, db *sql.DB, path, query, name, idName string, offends func(string) bool, what string) {
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		c.operational("%s", describe(path, err))
		return
	}
	defer func() { _ = rows.Close() }()
	total := 0
	var samples []string
	for rows.Next() {
		var id int64
		var text string
		if err := rows.Scan(&id, &text); err != nil {
			c.operational("%s", describe(path, err))
			return
		}
		if !offends(text) {
			continue
		}
		total++
		if len(samples) < sampleLimit {
			samples = append(samples, fmt.Sprintf("%s %d %q", idName, id, text))
		}
	}
	if err := rows.Err(); err != nil {
		c.operational("%s", describe(path, err))
		return
	}
	if total > 0 {
		c.fail("%s: %d %s (first %d: %s)", name, total, what, len(samples), strings.Join(samples, "; "))
	}
}

func readMetaFile(ctx context.Context, path string) (map[string]string, error) {
	db, err := openSQL(ctx, path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()
	return readMeta(ctx, db)
}

func readMeta(ctx context.Context, db *sql.DB) (map[string]string, error) {
	rows, err := db.QueryContext(ctx, `SELECT key, value FROM meta`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	meta := map[string]string{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		meta[k] = v
	}
	return meta, rows.Err()
}

// counts are the meta rows that count rows of a table, plus the forms the
// builder dropped.
func counts(meta map[string]string) map[string]int64 {
	out := map[string]int64{}
	for k, v := range meta {
		if !strings.HasSuffix(k, "_rows") && k != "forms_dropped_missing_lemma" {
			continue
		}
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			out[k] = n
		}
	}
	return out
}

// compare prints one line per count, old → new, and fails a guarded count that
// fell by more than maxDropPercent unless expectChange. Every other count is
// report only, as is one present in only one file.
func (c *checker) compare(old, current map[string]int64, expectChange bool) {
	keys := make([]string, 0, len(old)+len(current))
	for k := range old {
		keys = append(keys, k)
	}
	for k := range current {
		if _, ok := old[k]; !ok {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		o, hadOld := old[k]
		n, hasNew := current[k]
		switch {
		case !hadOld:
			_, _ = fmt.Fprintf(c.stdout, "%s: added (%d)\n", k, n)
		case !hasNew:
			_, _ = fmt.Fprintf(c.stdout, "%s: removed (was %d)\n", k, o)
		case o == 0 && n == 0:
			_, _ = fmt.Fprintf(c.stdout, "%s: 0 → 0 (0%%)\n", k)
		case o == 0:
			_, _ = fmt.Fprintf(c.stdout, "%s: 0 → %d (percentage unavailable)\n", k, n)
		default:
			_, _ = fmt.Fprintf(c.stdout, "%s: %d → %d (%+.1f%%)\n", k, o, n, percent(o, n))
		}
		if hadOld && hasNew && o > 0 && slices.Contains(guardedCounts, k) && (o-n)*100 > o*maxDropPercent && !expectChange {
			c.fail("%s fell %.1f%% (%d → %d), more than %d%%", k, -percent(o, n), o, n, maxDropPercent)
		}
	}
}

func percent(old, current int64) float64 {
	return float64(current-old) / float64(old) * 100
}
