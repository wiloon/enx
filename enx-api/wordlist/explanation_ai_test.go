package wordlist

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"enx-api/dictionary"
	"enx-api/dictionary/adapters"
	"enx-api/wiktionarybuild/wiktionarytest"
)

// entitled answers CanUseAI and counts the questions.
type entitled struct {
	allowed bool
	err     error
	asked   int
}

func (e *entitled) CanUseAI(context.Context, string) (bool, error) {
	e.asked++
	return e.allowed, e.err
}

// countingEcdict is an ECDICT that knows nothing and counts its reads.
type countingEcdict struct{ lookups int }

func (c *countingEcdict) Available() bool { return true }

func (c *countingEcdict) Lookup(context.Context, string) (dictionary.Entry, error) {
	c.lookups++
	return dictionary.Entry{}, dictionary.ErrNotInDictionary
}

// countingDefiner is a model that must never be asked: it counts its calls.
type countingDefiner struct{ calls int }

func (c *countingDefiner) DefineEnglishWord(context.Context, string) (dictionary.EnglishModelDefinition, dictionary.AIUsage, error) {
	c.calls++
	return dictionary.EnglishModelDefinition{IsWord: true, Quality: 9, Senses: []dictionary.Sense{{POS: "noun", Gloss: "Generated."}}}, dictionary.AIUsage{}, nil
}

// DefineWord is the Chinese-side call; it also counts, so a call on either
// path shows in calls.
func (c *countingDefiner) DefineWord(context.Context, string) (dictionary.Definition, dictionary.AIUsage, error) {
	c.calls++
	return dictionary.Definition{}, dictionary.AIUsage{}, nil
}

// richBilling and openLimiter let the model run, so a call would be possible.
type richBilling struct{}

func (richBilling) Priced() bool                                   { return true }
func (richBilling) Balance(context.Context, string) (int64, error) { return 100, nil }
func (richBilling) Settle(context.Context, string, dictionary.AIUsage) (int64, error) {
	return 1, nil
}

type openLimiter struct{}

func (openLimiter) AllowCall(string) bool       { return true }
func (openLimiter) AllowCacheWrite(string) bool { return true }

// storedSenses is the production reader with the English AI table wired and a
// model enabled, so any attempt to generate shows in definer.calls.
func storedSenses(t *testing.T, ent dictionary.Entitlements, ecdict dictionary.ExternalDictionary, wiktionary dictionary.Wiktionary, definer *countingDefiner) EnglishSenses {
	t.Helper()
	service := dictionary.NewService(adapters.NewWords(testDB), ecdict, ent, wiktionary)
	service.UseEnglishAI(adapters.NewAIEnglishDefinitions(testDB))
	service.EnableAI(definer, richBilling{}, openLimiter{}, dictionary.AIConfig{MinQuality: 1, PromptVersion: "test"})
	service.EnableEnglishAI(definer, "test")
	if !service.AIConfigured() {
		t.Fatal("fixture must be AI-configured so DefineWithAI could reach the model")
	}
	return service
}

// storeAI gives english's words row a stored English AI definition.
func storeAI(t *testing.T, english string, senses ...dictionary.Sense) {
	t.Helper()
	var id string
	if err := testDB.Raw("SELECT id FROM words WHERE english = ?", english).Scan(&id).Error; err != nil || id == "" {
		t.Fatalf("words row of %s = %q, %v", english, id, err)
	}
	row := dictionary.EnglishAIRow{WordID: id, Senses: senses, Quality: 9, PromptVersion: "test"}
	if _, err := adapters.NewAIEnglishDefinitions(testDB).Insert(context.Background(), row); err != nil {
		t.Fatal(err)
	}
}

func TestListHandlerShowsStoredEnglishAIDefinitionsToUsersWhoMayUseAI(t *testing.T) {
	wiktionary := adapters.OpenWiktionary(wiktionarytest.Create(t,
		`{"word":"wlaiknown","lang_code":"en","pos":"noun","senses":[{"glosses":["From Wiktionary."]}]}`,
	))
	user := "u-" + t.Name()
	// wlaionly is spelled with a curly apostrophe: ordinary identity resolution
	// canonicalises it, misses the live row and would go on to ECDICT.
	only := "wlai’only"
	for _, english := range []string{only, "wlaiknown", "wlainorow"} {
		insert(t, user, seed{english: english, chinese: "中", count: 1, createdAt: day, updatedAt: day})
	}
	pronounce(t, only, "ecdict-ipa")
	storeAI(t, only,
		dictionary.Sense{POS: "noun", Gloss: "From the AI."}, dictionary.Sense{POS: "verb", Gloss: "Second."})
	storeAI(t, "wlaiknown", dictionary.Sense{POS: "noun", Gloss: "AI loses to Wiktionary."})
	ecdict := &countingEcdict{}
	ent := &entitled{allowed: true}
	definer := &countingDefiner{}
	before := wordRows(t)

	_, words := explained(t, NewHandler(wordList, speaks{lang: dictionary.LanguageEnglish}, storedSenses(t, ent, ecdict, wiktionary, definer)), user)

	for english, want := range map[string]string{
		only:        `{"english":"wlai’only","chinese":"","pronunciation":"","sense":{"pos":"noun","gloss":"From the AI."}}`,
		"wlaiknown": `{"english":"wlaiknown","chinese":"","pronunciation":"","sense":{"pos":"noun","gloss":"From Wiktionary."}}`,
		"wlainorow": `{"english":"wlainorow","chinese":"","pronunciation":"","sense":null}`,
	} {
		assertExplanation(t, english, words[english], want)
	}
	if ent.asked != 1 {
		t.Errorf("entitlement checks = %d, want 1 for the whole page", ent.asked)
	}
	if ecdict.lookups != 0 {
		t.Errorf("ECDICT lookups = %d, want 0", ecdict.lookups)
	}
	if definer.calls != 0 {
		t.Errorf("model calls = %d, want 0", definer.calls)
	}
	if after := wordRows(t); !equal(after, before) {
		t.Errorf("words rows = %v, want unchanged %v", after, before)
	}
}

func TestListHandlerHidesStoredEnglishAIDefinitionsFromUsersWhoMayNot(t *testing.T) {
	wiktionary := adapters.OpenWiktionary(wiktionarytest.Create(t,
		`{"word":"wlunrelated","lang_code":"en","pos":"noun","senses":[{"glosses":["x"]}]}`,
	))
	for name, ent := range map[string]*entitled{
		"not entitled":  {allowed: false},
		"check errored": {allowed: true, err: errors.New("db down")},
	} {
		t.Run(name, func(t *testing.T) {
			user := "u-" + t.Name()
			english := "wlaihidden" + name[:3]
			insert(t, user, seed{english: english, count: 1, createdAt: day, updatedAt: day})
			storeAI(t, english, dictionary.Sense{POS: "noun", Gloss: "Hidden."})

			_, words := explained(t, NewHandler(wordList, speaks{lang: dictionary.LanguageEnglish}, storedSenses(t, ent, &countingEcdict{}, wiktionary, &countingDefiner{})), user)

			assertExplanation(t, english, words[english], `{"english":"`+english+`","chinese":"","pronunciation":"","sense":null}`)
		})
	}
}

// The entitlement is asked only when a word misses Wiktionary, and again for
// each request: a page of Wiktionary hits costs no check and nothing is cached.
func TestListHandlerAsksEntitlementLazilyAndPerRequest(t *testing.T) {
	wiktionary := adapters.OpenWiktionary(wiktionarytest.Create(t,
		`{"word":"wllazyhit","lang_code":"en","pos":"noun","senses":[{"glosses":["Hit."]}]}`,
	))
	hitUser, missUser := "u-hit-"+t.Name(), "u-miss-"+t.Name()
	insert(t, hitUser, seed{english: "wllazyhit", count: 1, createdAt: day, updatedAt: day})
	insert(t, missUser, seed{english: "wllazymiss", count: 1, createdAt: day, updatedAt: day})
	ent := &entitled{allowed: true}
	handler := NewHandler(wordList, speaks{lang: dictionary.LanguageEnglish}, storedSenses(t, ent, &countingEcdict{}, wiktionary, &countingDefiner{}))

	explained(t, handler, hitUser)
	if ent.asked != 0 {
		t.Errorf("entitlement checks after a page of Wiktionary hits = %d, want 0", ent.asked)
	}
	explained(t, handler, missUser)
	explained(t, handler, missUser)
	if ent.asked != 2 {
		t.Errorf("entitlement checks after two requests with a miss = %d, want 2", ent.asked)
	}
}

// wordRows is an ordered snapshot of every column of every words row.
func wordRows(t *testing.T) (rows []string) {
	t.Helper()
	result, err := testDB.Raw("SELECT * FROM words ORDER BY id").Rows()
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := result.Close(); err != nil {
			t.Error(err)
		}
	}()
	columns, err := result.Columns()
	if err != nil {
		t.Fatal(err)
	}
	for result.Next() {
		values := make([]any, len(columns))
		pointers := make([]any, len(columns))
		for i := range values {
			pointers[i] = &values[i]
		}
		if err := result.Scan(pointers...); err != nil {
			t.Fatal(err)
		}
		// %#v keeps the column boundaries and each value's type.
		rows = append(rows, fmt.Sprintf("%#v", values))
	}
	if err := result.Err(); err != nil {
		t.Fatal(err)
	}
	return rows
}
