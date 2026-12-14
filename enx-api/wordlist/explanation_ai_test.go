package wordlist

import (
	"context"
	"errors"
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

// storedSenses is the production reader with the English AI table wired.
func storedSenses(t *testing.T, ent dictionary.Entitlements, ecdict dictionary.ExternalDictionary, wiktionary dictionary.Wiktionary) EnglishSenses {
	t.Helper()
	service := dictionary.NewService(adapters.NewWords(testDB), ecdict, ent, wiktionary)
	service.UseEnglishAI(adapters.NewAIEnglishDefinitions(testDB))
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
	for _, english := range []string{"wlaionly", "wlaiknown", "wlainorow"} {
		insert(t, user, seed{english: english, chinese: "中", count: 1, createdAt: day, updatedAt: day})
	}
	pronounce(t, "wlaionly", "ecdict-ipa")
	storeAI(t, "wlaionly",
		dictionary.Sense{POS: "noun", Gloss: "From the AI."}, dictionary.Sense{POS: "verb", Gloss: "Second."})
	storeAI(t, "wlaiknown", dictionary.Sense{POS: "noun", Gloss: "AI loses to Wiktionary."})
	ecdict := &countingEcdict{}
	ent := &entitled{allowed: true}
	before := wordRows(t)

	_, words := explained(t, NewHandler(wordList, speaks{lang: dictionary.LanguageEnglish}, storedSenses(t, ent, ecdict, wiktionary)), user)

	for english, want := range map[string]string{
		"wlaionly":  `{"english":"wlaionly","chinese":"","pronunciation":"","sense":{"pos":"noun","gloss":"From the AI."}}`,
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

			_, words := explained(t, NewHandler(wordList, speaks{lang: dictionary.LanguageEnglish}, storedSenses(t, ent, &countingEcdict{}, wiktionary)), user)

			assertExplanation(t, english, words[english], `{"english":"`+english+`","chinese":"","pronunciation":"","sense":null}`)
		})
	}
}

func wordRows(t *testing.T) (rows []string) {
	t.Helper()
	if err := testDB.Raw("SELECT id || '|' || english || '|' || COALESCE(chinese, 'NULL') || '|' || COALESCE(pronunciation, 'NULL') || '|' || updated_at FROM words ORDER BY english").Scan(&rows).Error; err != nil {
		t.Fatal(err)
	}
	return rows
}
