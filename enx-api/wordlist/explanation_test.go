package wordlist

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"testing"

	"enx-api/dictionary"
	"enx-api/dictionary/adapters"
	"enx-api/wiktionarybuild/wiktionarytest"
)

type speaks struct {
	lang dictionary.Language
	err  error
}

func (s speaks) ExplanationLanguage(context.Context, string) (dictionary.Language, error) {
	return s.lang, s.err
}

// brokenWiktionary is a Wiktionary that is missing, or whose reads fail.
type brokenWiktionary struct{ unavailable bool }

func (w brokenWiktionary) Available() bool { return !w.unavailable }

func (w brokenWiktionary) Read(context.Context, string) (dictionary.WiktionaryRecords, error) {
	return dictionary.WiktionaryRecords{}, errors.New("disk I/O error")
}

// senses is the production sense reader over wiktionary.
func senses(wiktionary dictionary.Wiktionary) EnglishSenses {
	return dictionary.NewService(adapters.NewWords(testDB), adapters.Ecdict{}, nil, wiktionary)
}

// explained indexes the response rows by English spelling.
func explained(t *testing.T, h *Handler, userID string) (language string, words map[string]map[string]any) {
	t.Helper()
	w := serveList(t, h, userID, "")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d body=%s, want 200", w.Code, w.Body.String())
	}
	var got struct {
		ExplanationLanguage string           `json:"explanationLanguage"`
		Words               []map[string]any `json:"words"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal: %v body=%s", err, w.Body.String())
	}
	words = map[string]map[string]any{}
	for _, word := range got.Words {
		english, ok := word["english"].(string)
		if !ok {
			t.Fatalf("response row has no English spelling: %v", word)
		}
		words[english] = word
	}
	return got.ExplanationLanguage, words
}

func assertExplanation(t *testing.T, english string, row map[string]any, wantJSON string) {
	t.Helper()
	var want map[string]any
	if err := json.Unmarshal([]byte(wantJSON), &want); err != nil {
		t.Fatal(err)
	}
	got := map[string]any{}
	for key, value := range row {
		switch key {
		case "queryCount", "known", "firstLookedUpAt", "lastLookedUpAt":
			// List metadata is covered by the handler tests.
		default:
			got[key] = value
		}
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s = %v, want %s", english, got, wantJSON)
	}
}

// pronounce gives the word's row ECDICT's pronunciation.
func pronounce(t *testing.T, english, pronunciation string) {
	t.Helper()
	if err := testDB.Exec("UPDATE words SET pronunciation = ? WHERE english = ?", pronunciation, english).Error; err != nil {
		t.Fatal(err)
	}
}

func TestListHandlerExplainsEachRowFromWiktionaryInEnglish(t *testing.T) {
	wiktionary := adapters.OpenWiktionary(wiktionarytest.Create(t,
		`{"word":"wlgo","lang_code":"en","pos":"verb","sounds":[{"ipa":"/ɡoʊ/","tags":["US"]}],"senses":[{"glosses":["To move."],"examples":[{"text":"Go home."}]},{"glosses":["To leave."]}],"forms":[{"form":"wlwent","tags":["past"]}]}`,
		`{"word":"wlwent","lang_code":"en","pos":"verb","sounds":[{"ipa":"/wɛnt/","tags":["US"]},{"ipa":"/wɛnt-uk/","tags":["UK"]}],"senses":[{"glosses":["past of wlgo"],"form_of":[{"word":"wlgo"}],"tags":["form-of","past"]}]}`,
		`{"word":"wltea","lang_code":"en","pos":"noun","sounds":[{"ipa":"[tiː]","tags":["UK"]}],"senses":[{"glosses":["A drink."]}]}`,
		`{"word":"wlmute","lang_code":"en","pos":"adj","senses":[{"glosses":["Silent."]}]}`,
	))
	user := "u-" + t.Name()
	for _, english := range []string{"wlwent", "wltea", "wlmute", "wlunknown"} {
		insert(t, user, seed{english: english, chinese: "中", count: 1, createdAt: day, updatedAt: day})
		pronounce(t, english, "ecdict-ipa")
	}

	language, words := explained(t, NewHandler(wordList, speaks{lang: dictionary.LanguageEnglish}, senses(wiktionary)), user)

	if language != "en" {
		t.Errorf("explanationLanguage = %q, want en", language)
	}
	for english, want := range map[string]string{
		// A form shows its lemma's first sense and keeps its own pronunciation.
		"wlwent": `{"english":"wlwent","chinese":"","pronunciation":"wɛnt","sense":{"pos":"verb","gloss":"To move."}}`,
		// UK when there is no US.
		"wltea": `{"english":"wltea","chinese":"","pronunciation":"tiː","sense":{"pos":"noun","gloss":"A drink."}}`,
		// Never ECDICT's pronunciation.
		"wlmute":    `{"english":"wlmute","chinese":"","pronunciation":"","sense":{"pos":"adj","gloss":"Silent."}}`,
		"wlunknown": `{"english":"wlunknown","chinese":"","pronunciation":"","sense":null}`,
	} {
		assertExplanation(t, english, words[english], want)
	}
}

// Listing only reads: no words row is added or changed, and a word looked up
// only in English has no Chinese to show.
func TestListHandlerLeavesTheWordsRowsAloneInBothLanguages(t *testing.T) {
	wiktionary := adapters.OpenWiktionary(wiktionarytest.Create(t,
		`{"word":"wlro","lang_code":"en","pos":"verb","senses":[{"glosses":["To row."]}],"forms":[{"form":"wlrows","tags":["past"]}]}`,
	))
	user := "u-" + t.Name()
	insert(t, user, seed{english: "wlrows", chinese: "划", count: 1, createdAt: day, updatedAt: day})
	insert(t, user, seed{english: "wlnochinese", count: 1, createdAt: day, updatedAt: day})
	if err := testDB.Exec("UPDATE words SET chinese = NULL WHERE english = ?", "wlnochinese").Error; err != nil {
		t.Fatal(err)
	}
	snapshot := func() (rows []string) {
		if err := testDB.Raw("SELECT english || '|' || COALESCE(chinese, 'NULL') || '|' || COALESCE(pronunciation, 'NULL') || '|' || updated_at FROM words ORDER BY english").Scan(&rows).Error; err != nil {
			t.Fatal(err)
		}
		return rows
	}
	before := snapshot()

	explained(t, NewHandler(wordList, speaks{lang: dictionary.LanguageEnglish}, senses(wiktionary)), user)
	language, words := explained(t, NewHandler(wordList, speaks{lang: dictionary.LanguageZhHans}, senses(wiktionary)), user)

	if language != "zh-Hans" {
		t.Errorf("explanationLanguage = %q, want zh-Hans", language)
	}
	for english, want := range map[string]string{
		"wlrows":      `{"english":"wlrows","chinese":"划","pronunciation":"","sense":null}`,
		"wlnochinese": `{"english":"wlnochinese","chinese":"","pronunciation":"","sense":null}`,
	} {
		assertExplanation(t, english, words[english], want)
	}
	if after := snapshot(); !equal(after, before) {
		t.Errorf("words rows = %v, want unchanged %v", after, before)
	}
}

func TestListHandlerStillListsWhenWiktionaryCannotBeRead(t *testing.T) {
	user := "u-" + t.Name()
	insert(t, user, seed{english: "wlbroken", chinese: "坏", count: 1, createdAt: day, updatedAt: day})

	for name, wiktionary := range map[string]dictionary.Wiktionary{
		"unavailable": brokenWiktionary{unavailable: true},
		"failing":     brokenWiktionary{},
	} {
		t.Run(name, func(t *testing.T) {
			_, words := explained(t, NewHandler(wordList, speaks{lang: dictionary.LanguageEnglish}, senses(wiktionary)), user)

			want := `{"english":"wlbroken","chinese":"","pronunciation":"","sense":null}`
			assertExplanation(t, "wlbroken", words["wlbroken"], want)
		})
	}
}

func TestListHandlerFailsWhenTheLanguageCannotBeRead(t *testing.T) {
	w := serveList(t, NewHandler(wordList, speaks{err: errors.New("db down")}, nil), "u-"+t.Name(), "")

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status %d body=%s, want 500", w.Code, w.Body.String())
	}
}
