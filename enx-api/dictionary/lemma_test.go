package dictionary

import (
	"context"
	"errors"
	"testing"
)

const supersededChinese = "v. 取代, 接替( supersede的过去式和过去分词 )"

// lemmaFixture is Entries on the production Service over fakes.
type lemmaFixture struct {
	entries  *Entries
	words    *fakeWords
	external *fakeExternal
}

func newLemmaFixture(wiktionary Wiktionary, lang Language, external map[string]Entry) lemmaFixture {
	f := lemmaFixture{words: newFakeWords(), external: &fakeExternal{entries: external}}
	svc := NewService(f.words, f.external, &fakeEntitlements{}, wiktionary)
	f.entries = NewEntries(svc, &fakeMeter{}, nil, nil, &fakeLanguages{lang: lang})
	return f
}

// lookup runs a batch and returns its first result.
func (f lemmaFixture) lookup(t *testing.T, raw []string, opts ...LookupOption) Result {
	t.Helper()
	results, err := f.entries.Lookup(context.Background(), "u1", raw, "", opts...)
	if err != nil {
		t.Fatal(err)
	}
	if results[0].Status != EntryFound {
		t.Fatalf("got %+v, want a found entry", results[0])
	}
	return results[0].Result
}

func superseded(exchange string) map[string]Entry {
	return map[string]Entry{"superseded": {English: "superseded", Chinese: supersededChinese, Exchange: exchange}}
}

func TestEntriesNamesTheLemmaOfAFreshECDICTHit(t *testing.T) {
	f := newLemmaFixture(nil, LanguageZhHans, superseded("0:supersede/1:pd"))

	res := f.lookup(t, []string{"superseded"}, IncludeLemma(true))

	if res.Lemma != "supersede" || res.Chinese != supersededChinese || res.Source != SourceEcdict {
		t.Fatalf("got %+v, want the stored definition with lemma supersede", res)
	}
	if len(f.external.queried) != 1 {
		t.Fatalf("external reads %v, want one", f.external.queried)
	}
}

func TestEntriesNamesTheLemmaOfACachedWord(t *testing.T) {
	f := newLemmaFixture(nil, LanguageZhHans, superseded("0:supersede/1:pd"))
	f.words.seed("w1", Entry{English: "superseded", Chinese: "edited"})

	res := f.lookup(t, []string{"superseded"}, IncludeLemma(true))

	if res.Lemma != "supersede" || res.Chinese != "edited" || res.ID != "w1" || res.Source != SourceLocal {
		t.Fatalf("got %+v, want the cached definition with lemma supersede", res)
	}
	if len(f.external.queried) != 1 || len(f.words.added) != 0 {
		t.Fatalf("external reads %v, writes %v; want one read and no write", f.external.queried, f.words.added)
	}
}

func TestEntriesKeepsACachedDefinitionWhenTheLemmaReadFails(t *testing.T) {
	for name, tc := range map[string]struct {
		err         error
		unavailable bool
		reads       int
	}{
		"miss":        {err: ErrNotInDictionary, reads: 1},
		"timeout":     {err: ErrExternalTimeout, reads: 1},
		"error":       {err: errors.New("disk"), reads: 1},
		"unavailable": {unavailable: true},
	} {
		t.Run(name, func(t *testing.T) {
			f := newLemmaFixture(nil, LanguageZhHans, superseded("0:supersede"))
			f.words.seed("w1", Entry{English: "superseded", Chinese: supersededChinese})
			f.external.err, f.external.unavailable = tc.err, tc.unavailable

			res := f.lookup(t, []string{"superseded"}, IncludeLemma(true))

			if res.Lemma != "" || res.Chinese != supersededChinese || res.ID != "w1" {
				t.Fatalf("got %+v, want the cached definition and ID without a lemma", res)
			}
			if len(f.external.queried) != tc.reads {
				t.Fatalf("external reads %v, want %d", f.external.queried, tc.reads)
			}
		})
	}
}

func TestEntriesOmitsAnUnusableECDICTLemma(t *testing.T) {
	for name, entry := range map[string]Entry{
		"no 0: entry":                  {English: "superseded", Exchange: "p:superseded/d:superseding"},
		"empty 0: entry":               {English: "superseded", Exchange: "0:"},
		"case-only self-reference":     {English: "superseded", Exchange: "0:Superseded"},
		"a row for a different word":   {English: "super-seded", Exchange: "0:supersede"},
		"a phrase":                     {English: "superseded", Exchange: "0:as soon as possible"},
		"nothing once it's normalized": {English: "superseded", Exchange: "0:1990"},
	} {
		for _, cached := range []bool{false, true} {
			f := newLemmaFixture(nil, LanguageZhHans, map[string]Entry{"superseded": entry})
			if cached {
				f.words.seed("w1", Entry{English: "superseded", Chinese: supersededChinese})
			}
			if res := f.lookup(t, []string{"superseded"}, IncludeLemma(true)); res.Lemma != "" {
				t.Errorf("%s (cached %v): lemma %q, want none", name, cached, res.Lemma)
			}
		}
	}
}

func TestEntriesReadsNoLemmaUnlessASingleEntryOptsIn(t *testing.T) {
	for name, tc := range map[string]struct {
		raw  []string
		opts []LookupOption
	}{
		"no opt-in":                      {raw: []string{"superseded"}},
		"opt-in false":                   {raw: []string{"superseded"}, opts: []LookupOption{IncludeLemma(false)}},
		"a cached batch without opt-in":  {raw: []string{"superseded", "run"}},
		"several entries":                {raw: []string{"superseded", "run"}, opts: []LookupOption{IncludeLemma(true)}},
		"duplicates collapsing into one": {raw: []string{"superseded", "superseded"}, opts: []LookupOption{IncludeLemma(true)}},
	} {
		t.Run(name, func(t *testing.T) {
			f := newLemmaFixture(nil, LanguageZhHans, superseded("0:supersede"))
			f.words.seed("w1", Entry{English: "superseded", Chinese: supersededChinese})
			f.words.seed("w2", run)

			res := f.lookup(t, tc.raw, tc.opts...)

			if res.Lemma != "" || res.Chinese != supersededChinese {
				t.Fatalf("got %+v, want the definition without a lemma", res)
			}
			if len(f.external.queried) != 0 {
				t.Fatalf("external reads %v, want none", f.external.queried)
			}
		})
	}
}

func TestEntriesOmitsTheLemmaOfAFreshHitWithoutTheOptIn(t *testing.T) {
	f := newLemmaFixture(nil, LanguageZhHans, superseded("0:supersede"))

	if res := f.lookup(t, []string{"superseded"}); res.Lemma != "" {
		t.Fatalf("lemma %q, want none", res.Lemma)
	}
}

func TestEntriesNamesTheLemmaOfAnEnglishExplanation(t *testing.T) {
	wiktionary := &fakeWiktionary{keys: map[string]WiktionaryRecords{
		"ran": {Forms: []WiktionaryForm{form("run", "past")}},
		"run": {Entries: []WiktionaryEntry{entry("verb", "To move fast.")}},
		"saw": {
			Entries:   []WiktionaryEntry{entry("noun", "A cutting tool.")},
			Forms:     []WiktionaryForm{form("see", "past")},
			LemmaAlso: "see",
		},
		"see":                 {Entries: []WiktionaryEntry{entry("verb", "To perceive.")}},
		"tool":                {Entries: []WiktionaryEntry{entry("noun", "An instrument.")}},
		"asap":                {Forms: []WiktionaryForm{form("as soon as possible", "alt-of abbreviation")}},
		"as soon as possible": {Entries: []WiktionaryEntry{entry("adverb", "Quickly.")}},
	}}
	for word, want := range map[string]struct{ note, lemma, gloss string }{
		"ran":  {"past tense of run", "run", "To move fast."},
		"saw":  {"also past tense of see", "see", "A cutting tool."},
		"tool": {"", "", "An instrument."},
		"asap": {"abbreviation of as soon as possible", "", "Quickly."},
	} {
		f := newLemmaFixture(wiktionary, LanguageEnglish, nil)

		res := f.lookup(t, []string{word}, IncludeLemma(true))

		d := res.Definition
		if res.Lemma != want.lemma || d.LemmaNote != want.note || d.Senses[0].Gloss != want.gloss {
			t.Errorf("%s: lemma %q, note %q, senses %v; want %+v", word, res.Lemma, d.LemmaNote, d.Senses, want)
		}
		if res := f.lookup(t, []string{word}); res.Lemma != "" {
			t.Errorf("%s without the opt-in: lemma %q, want none", word, res.Lemma)
		}
	}
}
