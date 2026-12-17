package aitranslate

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"enx-api/aitranslate/llm/llmtest"
	"enx-api/aitranslate/sentence"
	"enx-api/aitranslate/sentenceword"
	"enx-api/dictionary"
)

// With the user's sentenceSpanPairs preference on, both sentence endpoints ask
// for span pairs in the same model call (ADR-103 Decision 5).

type fakeSentencePreferences struct {
	lang      dictionary.Language
	spanPairs bool
	err       error
}

func (f fakeSentencePreferences) SentencePreferences(context.Context, string) (dictionary.Language, bool, error) {
	return f.lang, f.spanPairs, f.err
}

func (f fakeSentencePreferences) SentenceSpanPairs(context.Context, string) (bool, error) {
	return f.spanPairs, f.err
}

const (
	pairedRequest      = `{"sentence":"The bank was steep."}`
	pairedWordsRequest = `{"sentence":"The bank was steep.","words":[{"word":"bank"}]}`
)

type pairedResult struct {
	status int
	body   map[string]any
	chat   *llmtest.Fake
	ledger *fakeTokenLedger
}

func callPaired(t *testing.T, prefs fakeSentencePreferences, endpoint, reply string) pairedResult {
	t.Helper()
	request := pairedRequest
	if endpoint == withWords {
		request = pairedWordsRequest
	}
	return callWithSentencePreferences(t, prefs, endpoint, request, reply)
}

func callWithSentencePreferences(t *testing.T, prefs fakeSentencePreferences, endpoint, request, reply string) pairedResult {
	t.Helper()
	chat := &llmtest.Fake{Reply: reply, Usage: usageCosting2}
	ledger := &fakeTokenLedger{balance: 100}
	h := NewHandler(chatProvider(chat), ledger, tokenTestPricing).WithSentencePreferences(prefs)
	var w *httptest.ResponseRecorder
	if endpoint == withWords {
		w = doPostSentenceWithWords(t, h, request)
	} else {
		w = doPost(t, h, request)
	}
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("response is not JSON: %s", w.Body.String())
	}
	return pairedResult{w.Code, body, chat, ledger}
}

func asJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

var pairedLanguages = []struct {
	lang               dictionary.Language
	translated         string
	sentencePrompt     string
	sentenceWordPrompt string
}{
	{dictionary.LanguageZhHans, "河岸很陡。", sentence.PairedSystemPrompt, sentenceword.PairedWordsSystemPrompt},
	{dictionary.LanguageEnglish, "The side of the river went up fast.", sentence.EnglishPairedSystemPrompt, sentenceword.EnglishPairedWordsSystemPrompt},
}

func TestSpanPairsReachTheResponseInBothLanguages(t *testing.T) {
	for _, l := range pairedLanguages {
		for _, endpoint := range []string{sentencePath, withWords} {
			t.Run(endpoint+"/"+string(l.lang), func(t *testing.T) {
				reply := asJSON(t, map[string]any{
					"sentence": l.translated,
					"words":    []any{map[string]string{"word": "bank", "chinese": "side of a river"}},
					"pairs":    []any{map[string]string{"original": "The bank", "translation": l.translated}},
				})
				got := callPaired(t, fakeSentencePreferences{lang: l.lang, spanPairs: true}, endpoint, reply)

				if got.status != http.StatusOK || got.body["chinese"] != l.translated {
					t.Fatalf("status = %d body = %v", got.status, got.body)
				}
				want := asJSON(t, []any{map[string]string{"original": "The bank", "translation": l.translated}})
				if asJSON(t, got.body["pairs"]) != want {
					t.Errorf("pairs = %s, want %s", asJSON(t, got.body["pairs"]), want)
				}
				if endpoint == withWords {
					wantWords := `[{"chinese":"side of a river","why":"","word":"bank"}]`
					if asJSON(t, got.body["words"]) != wantWords {
						t.Errorf("words = %s, want %s", asJSON(t, got.body["words"]), wantWords)
					}
				}
				if len(got.chat.Calls) != 1 {
					t.Fatalf("model calls = %d, want 1", len(got.chat.Calls))
				}
				wantPrompt := l.sentencePrompt
				if endpoint == withWords {
					wantPrompt = l.sentenceWordPrompt
				}
				if got.chat.Calls[0].System != wantPrompt {
					t.Errorf("system prompt = %q, want %q", got.chat.Calls[0].System, wantPrompt)
				}
			})
		}
	}
}

func TestMissingOrMalformedSpanPairsKeepTheSentence(t *testing.T) {
	replies := map[string]string{
		"absent":             `{"sentence":"河岸很陡。"}`,
		"null":               `{"sentence":"河岸很陡。","pairs":null}`,
		"not an array":       `{"sentence":"河岸很陡。","pairs":"none"}`,
		"entry not object":   `{"sentence":"河岸很陡。","pairs":["bank"]}`,
		"null entry":         `{"sentence":"河岸很陡。","pairs":[null]}`,
		"missing a field":    `{"sentence":"河岸很陡。","pairs":[{"original":"bank","translation":"河岸"},{"original":"steep"}]}`,
		"non-string field":   `{"sentence":"河岸很陡。","pairs":[{"original":"bank","translation":1}]}`,
		"truncated reply":    `{"sentence":"河岸很陡。","pairs":[{"original":"bank",`,
		"fenced, with prose": "Here:\n```json\n{\"sentence\":\"河岸很陡。\"}\n```",
	}
	for name, reply := range replies {
		for _, endpoint := range []string{sentencePath, withWords} {
			t.Run(endpoint+"/"+name, func(t *testing.T) {
				got := callPaired(t, fakeSentencePreferences{lang: dictionary.LanguageZhHans, spanPairs: true}, endpoint, reply)

				if got.status != http.StatusOK || got.body["chinese"] != "河岸很陡。" {
					t.Fatalf("status = %d body = %v", got.status, got.body)
				}
				if asJSON(t, got.body["pairs"]) != `[]` {
					t.Errorf("pairs = %s, want []", asJSON(t, got.body["pairs"]))
				}
				if endpoint == withWords {
					wantWords := `[{"chinese":"","why":"","word":"bank"}]`
					if asJSON(t, got.body["words"]) != wantWords {
						t.Errorf("words = %s, want the empty gloss %s", asJSON(t, got.body["words"]), wantWords)
					}
				}
				if len(got.chat.Calls) != 1 {
					t.Errorf("model calls = %d, want 1", len(got.chat.Calls))
				}
			})
		}
	}
}

// A combined reply can keep a usable gloss when pairs are unusable. The cases
// above only send empty glosses, so they would still pass if the handler
// dropped every gloss whenever pairs were malformed.
func TestMalformedPairsKeepAValidCombinedGloss(t *testing.T) {
	reply := `{"sentence":"河岸很陡。","words":[{"word":"bank","chinese":"河岸"}],"pairs":"none"}`
	got := callPaired(t, fakeSentencePreferences{lang: dictionary.LanguageZhHans, spanPairs: true}, withWords, reply)

	if got.status != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %v", got.status, got.body)
	}
	if got.body["chinese"] != "河岸很陡。" {
		t.Fatalf("chinese = %v, want 河岸很陡。", got.body["chinese"])
	}
	if asJSON(t, got.body["pairs"]) != `[]` {
		t.Fatalf("pairs = %s, want []", asJSON(t, got.body["pairs"]))
	}
	wantWords := `[{"chinese":"河岸","why":"","word":"bank"}]`
	if asJSON(t, got.body["words"]) != wantWords {
		t.Fatalf("words = %s, want the preserved gloss %s", asJSON(t, got.body["words"]), wantWords)
	}
	if len(got.chat.Calls) != 1 {
		t.Fatalf("model calls = %d, want 1", len(got.chat.Calls))
	}
}

func TestUnusablePairedReplyIs502AndStillBilled(t *testing.T) {
	cases := []struct {
		name  string
		lang  dictionary.Language
		reply string
	}{
		{"no sentence", dictionary.LanguageZhHans, `{"pairs":[{"original":"bank","translation":"河岸"}]}`},
		{"blank sentence", dictionary.LanguageZhHans, `{"sentence":"  ","pairs":[]}`},
		{"not JSON", dictionary.LanguageZhHans, `河岸很陡。`},
		{"Chinese restatement", dictionary.LanguageEnglish, `{"sentence":"河岸很陡。","pairs":[]}`},
	}
	for _, c := range cases {
		for _, endpoint := range []string{sentencePath, withWords} {
			t.Run(endpoint+"/"+c.name, func(t *testing.T) {
				got := callPaired(t, fakeSentencePreferences{lang: c.lang, spanPairs: true}, endpoint, c.reply)

				if got.status != http.StatusBadGateway {
					t.Fatalf("status = %d body = %v, want 502", got.status, got.body)
				}
				if len(got.ledger.settleCalls) != 1 {
					t.Errorf("Settle calls = %d, want 1 (ADR-094)", len(got.ledger.settleCalls))
				}
			})
		}
	}
}

func TestSpanPairsOffKeepsThePromptAndTheResponseShape(t *testing.T) {
	for _, l := range pairedLanguages {
		for _, endpoint := range []string{sentencePath, withWords} {
			t.Run(endpoint+"/"+string(l.lang), func(t *testing.T) {
				reply := l.translated
				prompt := sentence.SystemPrompt
				if l.lang == dictionary.LanguageEnglish {
					prompt = sentence.EnglishSystemPrompt
				}
				if endpoint == withWords {
					reply = asJSON(t, map[string]any{"sentence": l.translated, "words": []any{}})
					prompt = sentenceword.WordsSystemPrompt
					if l.lang == dictionary.LanguageEnglish {
						prompt = sentenceword.EnglishWordsSystemPrompt
					}
				}
				got := callPaired(t, fakeSentencePreferences{lang: l.lang}, endpoint, reply)

				if got.status != http.StatusOK || got.body["chinese"] != l.translated {
					t.Fatalf("status = %d body = %v", got.status, got.body)
				}
				if _, ok := got.body["pairs"]; ok {
					t.Errorf("body has pairs with the preference off: %v", got.body)
				}
				if got.chat.Calls[0].System != prompt {
					t.Errorf("system prompt = %q", got.chat.Calls[0].System)
				}
			})
		}
	}
}

func TestSentencePreferenceReadFailureIsTheExplanationLanguageError(t *testing.T) {
	for _, endpoint := range []string{sentencePath, withWords} {
		t.Run(endpoint, func(t *testing.T) {
			got := callPaired(t, fakeSentencePreferences{err: errors.New("db down"), spanPairs: true}, endpoint, "x")

			if got.status < 500 {
				t.Fatalf("status = %d body = %v, want a server error", got.status, got.body)
			}
			if len(got.chat.Calls) != 0 || len(got.ledger.settleCalls) != 0 {
				t.Errorf("model calls = %d, settles = %d; want none", len(got.chat.Calls), len(got.ledger.settleCalls))
			}
		})
	}
}

func TestSentencePromptsRenderChineseAndMixedSources(t *testing.T) {
	for _, source := range []struct {
		name, text, word string
	}{
		{"Chinese", "请重启路由器", "路由器"},
		{"mixed", "请重启 router", "router"},
	} {
		for _, output := range []struct {
			language                     dictionary.Language
			instruction, sentence, gloss string
		}{
			{dictionary.LanguageEnglish, "plain English at CEFR B1", "Please restart the router.", "a device that connects you to the internet"},
			{dictionary.LanguageZhHans, "natural, fluent Simplified Chinese", "请重启路由器", "连接网络的设备"},
		} {
			for _, endpoint := range []string{sentencePath, withWords} {
				for _, format := range []string{"plain", "paired"} {
					t.Run(source.name+"/"+string(output.language)+"/"+endpoint+"/"+format, func(t *testing.T) {
						sourceText := "  " + source.text + "　"
						request := map[string]any{"sentence": sourceText}
						reply := map[string]any{"sentence": output.sentence}
						want := map[string]any{"success": true, "chinese": output.sentence, "explanationLanguage": output.language}
						if endpoint == withWords {
							request["words"] = []any{map[string]string{"word": source.word}}
							words := []any{map[string]string{"word": source.word, "chinese": output.gloss, "why": ""}}
							reply["words"], want["words"] = words, words
						}
						paired := format == "paired"
						if paired {
							pairs := []any{map[string]string{"original": source.text, "translation": output.sentence}}
							want["pairs"] = pairs
							if output.language == dictionary.LanguageEnglish {
								pairs = append(pairs, map[string]string{"original": source.text, "translation": "Please 重启 the router."})
							}
							reply["pairs"] = pairs
						}
						rawReply := output.sentence
						if paired || endpoint == withWords {
							rawReply = asJSON(t, reply)
						}
						got := callWithSentencePreferences(t, fakeSentencePreferences{lang: output.language, spanPairs: paired}, endpoint, asJSON(t, request), rawReply)
						if got.status != http.StatusOK || len(got.chat.Calls) != 1 {
							t.Fatalf("status = %d, body = %v, calls = %v", got.status, got.body, got.chat.Calls)
						}
						assertJSON(t, []byte(asJSON(t, got.body)), asJSON(t, want))
						call := got.chat.Calls[0]
						original := call.User
						if endpoint == withWords {
							original, _, _ = strings.Cut(strings.TrimPrefix(original, "Sentence: "), "\nWords:")
						}
						if original != sourceText {
							t.Errorf("model received source %q, want %q", original, sourceText)
						}
						instructions := []string{"English, Chinese, or a mix of both", "without spaces or terminal punctuation", "entire source", output.instruction}
						if paired {
							instructions = append(instructions, "excerpt copied character for character from the original source", "excerpt copied character for character from your")
						}
						for _, instruction := range instructions {
							if !strings.Contains(call.System, instruction) {
								t.Errorf("system prompt lacks %q", instruction)
							}
						}
					})
				}
			}
		}
	}
}
