package aitranslate

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"enx-api/aitranslate/llm/llmtest"
)

// The dictionary sense list and the in-context pick (ADR-103 Decision 2),
// through both endpoints with fake model replies.

const thanSenses = `["conj Used to compare.","prep In comparison to."]`

// senseValues are the "sense" members a model may answer with, and whether the
// response carries one.
var senseValues = []struct {
	name   string
	member string
	want   string
}{
	{"first", `,"sense":1`, "1"},
	{"last", `,"sense":2`, "2"},
	{"missing", ``, ""},
	{"null", `,"sense":null`, ""},
	{"zero", `,"sense":0`, ""},
	{"negative", `,"sense":-1`, ""},
	{"out of range", `,"sense":3`, ""},
	{"fraction", `,"sense":1.5`, ""},
	{"integral float", `,"sense":1.0`, ""},
	{"exponent", `,"sense":1e0`, ""},
	{"string", `,"sense":"1"`, ""},
	{"array", `,"sense":[1]`, ""},
}

func postSense(t *testing.T, reply string, post func(*testing.T, *Handler, string) (int, []byte), body string) (map[string]json.RawMessage, *llmtest.Fake) {
	t.Helper()
	fake := &llmtest.Fake{Reply: reply, Usage: usageCosting2}
	h := NewHandler(chatProvider(fake), &fakeTokenLedger{balance: 100}, tokenTestPricing)
	code, raw := post(t, h, body)
	if code != http.StatusOK {
		t.Fatalf("status: got %d want 200, body=%s", code, raw)
	}
	var resp map[string]json.RawMessage
	if err := json.Unmarshal(raw, &resp); err != nil {
		t.Fatal(err)
	}
	return resp, fake
}

func postStandalone(t *testing.T, h *Handler, body string) (int, []byte) {
	w := doPostWordInContext(t, h, body)
	return w.Code, w.Body.Bytes()
}

func postCombined(t *testing.T, h *Handler, body string) (int, []byte) {
	w := doPostSentenceWithWords(t, h, body)
	return w.Code, w.Body.Bytes()
}

func combinedEntries(t *testing.T, resp map[string]json.RawMessage) []map[string]json.RawMessage {
	t.Helper()
	var words []map[string]json.RawMessage
	if err := json.Unmarshal(resp["words"], &words); err != nil {
		t.Fatal(err)
	}
	return words
}

func wantMember(t *testing.T, resp map[string]json.RawMessage, key, want string) {
	t.Helper()
	got, present := resp[key]
	if want == "" {
		if present {
			t.Errorf("%q should be omitted, got %s", key, got)
		}
		return
	}
	if string(got) != want {
		t.Errorf("%q: got %q want %q", key, got, want)
	}
}

func TestWordInContextHandlerSense(t *testing.T) {
	body := `{"sentence":"Taller than me.","word":"than","dictionaryDefinition":"conj Used to compare.","dictionarySenses":` + thanSenses + `}`
	for _, tc := range senseValues {
		t.Run(tc.name, func(t *testing.T) {
			resp, _ := postSense(t, `{"word":"比","why":"原因"`+tc.member+`}`, postStandalone, body)
			wantMember(t, resp, "sense", tc.want)
			wantMember(t, resp, "chinese", `"比"`)
			wantMember(t, resp, "why", `"原因"`)
		})
	}
}

func TestSentenceWithWordsHandlerSense(t *testing.T) {
	body := `{"sentence":"Taller than me.","words":[{"word":"than","dictionarySenses":` + thanSenses + `}]}`
	for _, tc := range senseValues {
		t.Run(tc.name, func(t *testing.T) {
			resp, _ := postSense(t, `{"sentence":"比我高。","words":[{"word":"than","chinese":"比","why":"原因"`+tc.member+`}]}`, postCombined, body)
			word := combinedEntries(t, resp)[0]
			wantMember(t, word, "sense", tc.want)
			wantMember(t, word, "chinese", `"比"`)
			// A word sent with a list and no dictionaryDefinition still has
			// dictionary evidence, so its why survives.
			wantMember(t, word, "why", `"原因"`)
		})
	}
}

// Each pick is checked against its own word's list, and a word with no usable
// gloss carries none.
func TestSentenceWithWordsHandlerSensePerWord(t *testing.T) {
	reply := `{"sentence":"译","words":[` +
		`{"word":"one","chinese":"一","sense":2},` +
		`{"word":"three","chinese":"三","sense":2},` +
		`{"word":"blank","chinese":" ","sense":1},` +
		`{"word":"plain","chinese":"平","sense":1}]}`
	body := `{"sentence":"s","words":[` +
		`{"word":"one","dictionarySenses":["only"]},` +
		`{"word":"three","dictionarySenses":["a","b","c"]},` +
		`{"word":"blank","dictionarySenses":["a"]},` +
		`{"word":"plain","dictionaryDefinition":"def"}]}`
	resp, _ := postSense(t, reply, postCombined, body)

	words := combinedEntries(t, resp)
	for i, want := range []string{"", "2", "", ""} {
		wantMember(t, words[i], "sense", want)
	}
}

func TestWordInContextHandlerPromptSendsNumberedSenses(t *testing.T) {
	_, fake := postSense(t, `{"word":"比"}`, postStandalone,
		`{"sentence":"Taller than me.","word":"than","dictionaryDefinition":"superseded","lemmaNote":"form of then","dictionarySenses":`+thanSenses+`}`)

	want := "Sentence: Taller than me.\nWord: than\nLemma note: form of then\n" +
		"Dictionary senses:\n1. conj Used to compare.\n2. prep In comparison to."
	if got := fake.Calls[0].User; got != want {
		t.Errorf("provider got %q, want %q", got, want)
	}
	if system := fake.Calls[0].System; !strings.Contains(system, `"sense"`) || !strings.Contains(system, "direct match") {
		t.Errorf("system prompt does not ask for a direct-match sense:\n%s", system)
	}
}

func TestSentenceWithWordsHandlerPromptSendsNumberedSenses(t *testing.T) {
	_, fake := postSense(t, `{"sentence":"译","words":[]}`, postCombined,
		`{"sentence":"s","words":[`+
			`{"word":"than","dictionaryDefinition":"superseded","lemmaNote":"form of then","dictionarySenses":`+thanSenses+`},`+
			`{"word":"bank","dictionaryChinese":"n. 银行","dictionarySenses":[]}]}`)

	want := "Sentence: s\nWords:\n1. than\n   Lemma note: form of then\n   Dictionary senses:\n" +
		"   1. conj Used to compare.\n   2. prep In comparison to.\n" +
		"2. bank | Dictionary definition: n. 银行"
	if got := fake.Calls[0].User; got != want {
		t.Errorf("provider got %q, want %q", got, want)
	}
	if system := fake.Calls[0].System; !strings.Contains(system, `"sense"`) || !strings.Contains(system, "direct match") {
		t.Errorf("system prompt does not ask for a direct-match sense:\n%s", system)
	}
}

// A request with no list keeps the dictionaryDefinition fallback and answers
// without the field, whatever the model says.
func TestSenseOmittedForRequestWithoutList(t *testing.T) {
	for _, list := range []string{``, `,"dictionarySenses":[]`} {
		resp, fake := postSense(t, `{"word":"比","why":"","sense":1}`, postStandalone,
			`{"sentence":"s","word":"than","dictionaryChinese":"conj. 比"`+list+`}`)
		wantMember(t, resp, "sense", "")
		if got, want := fake.Calls[0].User, "Sentence: s\nWord: than\nDictionary definition: conj. 比"; got != want {
			t.Errorf("provider got %q, want %q", got, want)
		}

		resp, _ = postSense(t, `{"sentence":"译","words":[{"word":"than","chinese":"比","sense":1}]}`, postCombined,
			`{"sentence":"s","words":[{"word":"than","dictionaryDefinition":"conj. 比"`+list+`}]}`)
		wantMember(t, combinedEntries(t, resp)[0], "sense", "")
	}
}
