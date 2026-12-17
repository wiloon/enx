package aitranslate

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"enx-api/aitranslate/llm/llmtest"
	"enx-api/aitranslate/sentenceword"
	"enx-api/aitranslate/wordcontext"
	"enx-api/dictionary"
)

// The simpler synonym (ADR-103 Decision 3) through both endpoints with fake
// model replies.

const (
	synSentence      = "He works for multinational companies that pay him."
	synInContextBody = `{"sentence":"` + synSentence + `","word":"multinational"}`
	synCombinedBody  = `{"sentence":"` + synSentence + `","words":[{"word":"multinational"},{"word":"companies"}]}`
)

func TestEnglishPromptsAskForASimplerSynonym(t *testing.T) {
	for name, prompt := range map[string]string{
		"in context":      wordcontext.EnglishSystemPrompt,
		"combined":        sentenceword.EnglishWordsSystemPrompt,
		"combined paired": sentenceword.EnglishPairedWordsSystemPrompt,
	} {
		if !strings.Contains(prompt, `"synonym"`) {
			t.Errorf("%s: prompt does not ask for a synonym", name)
		}
	}
	for name, prompt := range map[string]string{
		"in context":      wordcontext.SystemPrompt,
		"combined":        sentenceword.WordsSystemPrompt,
		"combined paired": sentenceword.PairedWordsSystemPrompt,
	} {
		if strings.Contains(prompt, "synonym") {
			t.Errorf("%s: zh-Hans prompt mentions a synonym", name)
		}
	}
}

func TestWordInContextSynonymReachesTheResponse(t *testing.T) {
	for _, tc := range []struct{ name, body, reply, want string }{
		{"word", synInContextBody, `{"word":"in many countries","why":"","synonym":"  global "}`, `"global"`},
		{"phrase", `{"sentence":"He gave up smoking.","word":"gave up"}`, `{"word":"stopped","why":"","synonym":"quit"}`, `"quit"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := callIn(t, dictionary.LanguageEnglish, inContext, tc.body, tc.reply)
			if got.status != http.StatusOK {
				t.Fatalf("status = %d, body = %s", got.status, got.body)
			}
			var resp map[string]json.RawMessage
			if err := json.Unmarshal([]byte(got.body), &resp); err != nil {
				t.Fatal(err)
			}
			wantMember(t, resp, "synonym", tc.want)
			if len(got.chat.Calls) != 1 {
				t.Errorf("chat calls = %d, want 1", len(got.chat.Calls))
			}
		})
	}
}

// A synonym that is missing, unusable, equal to the target or Chinese costs
// only the synonym.
var unusableSynonyms = []struct{ name, member string }{
	{"absent", ``},
	{"empty", `,"synonym":""`},
	{"whitespace", `,"synonym":" \t "`},
	{"null", `,"synonym":null`},
	{"number", `,"synonym":3`},
	{"array", `,"synonym":["global"]`},
	{"object", `,"synonym":{"a":"b"}`},
	{"same as target", `,"synonym":"multinational"`},
	{"same as target, other case", `,"synonym":" MultiNational "`},
	{"Han absent from the source", `,"synonym":"全球"`},
}

func TestWordInContextUnusableSynonymKeepsTheGloss(t *testing.T) {
	for _, tc := range unusableSynonyms {
		t.Run(tc.name, func(t *testing.T) {
			got := callIn(t, dictionary.LanguageEnglish, inContext,
				`{"sentence":"`+synSentence+`","word":"multinational","dictionarySenses":["a","b"]}`,
				`{"word":"in many countries","why":"it is a compound","sense":1`+tc.member+`}`)
			if got.status != http.StatusOK {
				t.Fatalf("status = %d, body = %s", got.status, got.body)
			}
			var resp map[string]json.RawMessage
			if err := json.Unmarshal([]byte(got.body), &resp); err != nil {
				t.Fatal(err)
			}
			wantMember(t, resp, "synonym", "")
			wantMember(t, resp, "chinese", `"in many countries"`)
			wantMember(t, resp, "why", `"it is a compound"`)
			wantMember(t, resp, "sense", "1")
			if len(got.chat.Calls) != 1 {
				t.Errorf("chat calls = %d, want 1 (no retry)", len(got.chat.Calls))
			}
		})
	}
}

func TestWordInContextDropsSynonymWithHan(t *testing.T) {
	got := callIn(t, dictionary.LanguageEnglish, inContext,
		`{"sentence":"The sign said 北京.","word":"sign"}`, `{"word":"a board","why":"","synonym":"board with 北京"}`)
	if got.status != http.StatusOK {
		t.Fatalf("status = %d, body = %s", got.status, got.body)
	}
	assertJSON(t, []byte(got.body), `{"success":true,"explanationLanguage":"en","chinese":"a board","why":""}`)
}

// A reply that is not valid JSON as a whole is recovered field by field and
// carries no synonym.
func TestWordInContextRecoveredReplyHasNoSynonym(t *testing.T) {
	got := callIn(t, dictionary.LanguageEnglish, inContext, synInContextBody,
		`{"word":"in many countries" oops, "synonym":"global", "why":""}`)
	if got.status != http.StatusOK {
		t.Fatalf("status = %d, body = %s", got.status, got.body)
	}
	var resp map[string]json.RawMessage
	if err := json.Unmarshal([]byte(got.body), &resp); err != nil {
		t.Fatal(err)
	}
	wantMember(t, resp, "chinese", `"in many countries"`)
	wantMember(t, resp, "synonym", "")
}

func TestWordInContextSynonymIsOmittedInZhHans(t *testing.T) {
	got := callIn(t, dictionary.LanguageZhHans, inContext, synInContextBody, `{"word":"跨国的","why":"","synonym":"global"}`)
	var resp map[string]json.RawMessage
	if err := json.Unmarshal([]byte(got.body), &resp); err != nil {
		t.Fatal(err)
	}
	wantMember(t, resp, "synonym", "")
	wantMember(t, resp, "chinese", `"跨国的"`)
}

func TestCombinedSynonymIsPerWord(t *testing.T) {
	reply := `{"sentence":"He works for firms in many countries.","words":[` +
		`{"word":"multinational","chinese":"in many countries","why":"","synonym":" global "},` +
		`{"word":"companies","chinese":"businesses","why":"","synonym":"firms"}]}`
	got := callIn(t, dictionary.LanguageEnglish, withWords, synCombinedBody, reply)
	if got.status != http.StatusOK {
		t.Fatalf("status = %d, body = %s", got.status, got.body)
	}
	var resp map[string]json.RawMessage
	if err := json.Unmarshal([]byte(got.body), &resp); err != nil {
		t.Fatal(err)
	}
	words := combinedEntries(t, resp)
	wantMember(t, words[0], "synonym", `"global"`)
	wantMember(t, words[1], "synonym", `"firms"`)
	if len(got.chat.Calls) != 1 {
		t.Errorf("chat calls = %d, want 1", len(got.chat.Calls))
	}
}

func TestCombinedPairedSynonymReachesTheResponse(t *testing.T) {
	chat := &llmtest.Fake{Usage: usageCosting2, Reply: `{"sentence":"He works for firms in many countries.","words":[` +
		`{"word":"multinational","chinese":"in many countries","why":"","synonym":"global"}],"pairs":[]}`}
	h := NewHandler(chatProvider(chat), &fakeTokenLedger{balance: 100}, tokenTestPricing).
		WithSentencePreferences(fakeSentencePreferences{lang: dictionary.LanguageEnglish, spanPairs: true})
	w := doPostSentenceWithWords(t, h, `{"sentence":"`+synSentence+`","words":[{"word":"multinational"}]}`)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var resp map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	wantMember(t, combinedEntries(t, resp)[0], "synonym", `"global"`)
	if chat.Calls[0].System != sentenceword.EnglishPairedWordsSystemPrompt {
		t.Error("paired English prompt not sent")
	}
}

func TestCombinedUnusableSynonymKeepsTheGloss(t *testing.T) {
	for _, tc := range unusableSynonyms {
		t.Run(tc.name, func(t *testing.T) {
			reply := `{"sentence":"He works for firms in many countries.","words":[` +
				`{"word":"multinational","chinese":"in many countries","why":"a compound","sense":1` + tc.member + `}]}`
			got := callIn(t, dictionary.LanguageEnglish, withWords,
				`{"sentence":"`+synSentence+`","words":[{"word":"multinational","dictionarySenses":["a","b"]}]}`, reply)
			if got.status != http.StatusOK {
				t.Fatalf("status = %d, body = %s", got.status, got.body)
			}
			var resp map[string]json.RawMessage
			if err := json.Unmarshal([]byte(got.body), &resp); err != nil {
				t.Fatal(err)
			}
			word := combinedEntries(t, resp)[0]
			wantMember(t, word, "synonym", "")
			wantMember(t, word, "chinese", `"in many countries"`)
			wantMember(t, word, "why", `"a compound"`)
			wantMember(t, word, "sense", "1")
			if len(got.chat.Calls) != 1 {
				t.Errorf("chat calls = %d, want 1", len(got.chat.Calls))
			}
		})
	}
}

func TestCombinedSynonymNeedsAUsableGlossAndEnglish(t *testing.T) {
	reply := `{"sentence":"He works for firms.","words":[` +
		`{"word":"multinational","chinese":" ","synonym":"global"},` +
		`{"word":"companies","chinese":"businesses","synonym":"firms"}]}`
	got := callIn(t, dictionary.LanguageEnglish, withWords, synCombinedBody, reply)
	var resp map[string]json.RawMessage
	if err := json.Unmarshal([]byte(got.body), &resp); err != nil {
		t.Fatal(err)
	}
	words := combinedEntries(t, resp)
	wantMember(t, words[0], "synonym", "")
	wantMember(t, words[1], "synonym", `"firms"`)

	zh := callIn(t, dictionary.LanguageZhHans, withWords, synCombinedBody, reply)
	if err := json.Unmarshal([]byte(zh.body), &resp); err != nil {
		t.Fatal(err)
	}
	for _, w := range combinedEntries(t, resp) {
		wantMember(t, w, "synonym", "")
	}
}

func TestCombinedDropsSynonymWithHanAndKeepsEnglishSynonym(t *testing.T) {
	reply := `{"sentence":"A board showed Beijing.","words":[` +
		`{"word":"sign","chinese":"a board","synonym":"board with 北京"},` +
		`{"word":"said","chinese":"showed","synonym":"displayed"}]}`
	got := callIn(t, dictionary.LanguageEnglish, withWords,
		`{"sentence":"The sign said 北京.","words":[{"word":"sign"},{"word":"said"}]}`, reply)
	var resp map[string]json.RawMessage
	if err := json.Unmarshal([]byte(got.body), &resp); err != nil {
		t.Fatal(err)
	}
	wantMember(t, resp, "chinese", `"A board showed Beijing."`)
	words := combinedEntries(t, resp)
	wantMember(t, words[0], "synonym", "")
	wantMember(t, words[0], "chinese", `"a board"`)
	wantMember(t, words[1], "synonym", `"displayed"`)
	wantMember(t, words[1], "chinese", `"showed"`)
}
