package aitranslate_test

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"enx-api/ailimit"
	"enx-api/aitranslate"
	"enx-api/aitranslate/llm/llmtest"
	"enx-api/aitranslate/sentence"
	"enx-api/aitranslate/sentenceword"
	"enx-api/aitranslate/wordcontext"
	"enx-api/billing/credit"
	dictadapters "enx-api/dictionary/adapters"
	"enx-api/dictsample"
	"enx-api/entitlement"
	"enx-api/middleware"
	"enx-api/preferences"

	"github.com/gin-gonic/gin"
)

// The three in-context endpoints accept a request-level explanationLanguage
// (ADR-146 Decision 3). These tests wire them as production does: the
// adapters over a real preferences.Service, behind AcceptLanguage().

// recordingStore is an in-memory preferences.Store that remembers what it was
// asked for.
type recordingStore struct {
	mu     sync.Mutex
	values map[preferences.Key]any
	calls  []string
}

func (s *recordingStore) record(call string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls = append(s.calls, call)
}

func (s *recordingStore) Load(context.Context, string) (map[preferences.Key]any, error) {
	s.record("Load")
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[preferences.Key]any{}
	for k, v := range s.values {
		out[k] = v
	}
	return out, nil
}

func (s *recordingStore) LoadKey(_ context.Context, _ string, key preferences.Key) (any, bool, error) {
	s.record("LoadKey:" + string(key))
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.values[key]
	return v, ok, nil
}

func (s *recordingStore) Save(_ context.Context, _ string, key preferences.Key, value any) error {
	s.record("Save:" + string(key))
	s.mu.Lock()
	defer s.mu.Unlock()
	s.values[key] = value
	return nil
}

func (s *recordingStore) SaveIfAbsent(_ context.Context, _ string, key preferences.Key, value any) error {
	s.record("SaveIfAbsent:" + string(key))
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.values[key]; !ok {
		s.values[key] = value
	}
	return nil
}

func (s *recordingStore) Clear(_ context.Context, _ string, key preferences.Key) error {
	s.record("Clear:" + string(key))
	return nil
}

type aiUser struct{}

func (aiUser) Status(context.Context, string) (entitlement.Status, error) {
	return entitlement.Status{Subscribed: true, CanUseAI: true}, nil
}

type countingGate struct{ checks int }

func (g *countingGate) Check(context.Context, string) ailimit.Verdict {
	g.checks++
	return ailimit.Allowed
}

type countingLedger struct{ balances, settles int }

func (l *countingLedger) Balance(context.Context, string) (int64, error) {
	l.balances++
	return 100, nil
}

func (l *countingLedger) Settle(context.Context, string, string, int64) error {
	l.settles++
	return nil
}

type override struct {
	store  *recordingStore
	chat   *llmtest.Fake
	ledger *countingLedger
	gate   *countingGate
	router *gin.Engine
}

func newOverride(t *testing.T, saved map[preferences.Key]any, reply string) *override {
	t.Helper()
	gin.SetMode(gin.TestMode)
	if saved == nil {
		saved = map[preferences.Key]any{}
	}
	o := &override{
		store:  &recordingStore{values: saved},
		chat:   &llmtest.Fake{Reply: reply, Usage: aitranslateUsage},
		ledger: &countingLedger{},
		gate:   &countingGate{},
	}
	langs := dictadapters.ExplanationLanguages{Preferences: preferences.NewService(o.store, aiUser{})}
	provider := &aitranslate.Provider{Chat: o.chat.Chat, RephraseChat: o.chat.Chat, ParseAttempts: 1}
	h := aitranslate.NewHandler(provider, o.ledger, credit.TokenPricing{WeightIn: 1, WeightOut: 3, Divisor: 3000}).
		WithExplanationLanguages(langs).
		WithSentencePreferences(langs).
		WithTrialGate(o.gate)
	o.router = gin.New()
	o.router.Use(middleware.AcceptLanguage(), func(c *gin.Context) { c.Set("user_id", "u1") })
	o.router.POST("/api/translate/sentence", h.TranslateSentence)
	o.router.POST("/api/translate/word-in-context", h.TranslateWordInContext)
	o.router.POST("/api/translate/sentence-with-words", h.TranslateSentenceWithWords)
	return o
}

var aitranslateUsage = aitranslate.Usage{PromptTokens: 600, CompletionTokens: 900}

func (o *override) post(t *testing.T, endpoint, body, acceptLanguage string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/translate/"+endpoint, bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	if acceptLanguage != "" {
		req.Header.Set("Accept-Language", acceptLanguage)
	}
	w := httptest.NewRecorder()
	o.router.ServeHTTP(w, req)
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("body %q is not JSON: %v", w.Body.String(), err)
	}
	return w.Code, out
}

// endpointCase is one endpoint's request, its prompt in each language, and the
// model's reply in each language.
type endpointCase struct {
	endpoint string
	// request is a JSON object body without its closing brace, so a test can
	// append an explanationLanguage field.
	request  string
	zhPrompt string
	enPrompt string
	zhReply  string
	enReply  string
}

var overrideEndpoints = []endpointCase{
	{"sentence", `{"sentence":"The bank was steep."`,
		sentence.SystemPrompt, sentence.EnglishSystemPrompt,
		"河岸很陡。", "The side of the river went up fast."},
	{"word-in-context", `{"sentence":"The bank was steep.","word":"bank"`,
		wordcontext.SystemPrompt, wordcontext.EnglishSystemPrompt,
		`{"word":"河岸","why":""}`, `{"word":"the side of a river","why":""}`},
	{"sentence-with-words", `{"sentence":"The bank was steep.","words":[{"word":"bank"}]`,
		sentenceword.WordsSystemPrompt, sentenceword.EnglishWordsSystemPrompt,
		`{"sentence":"河岸很陡。","words":[{"word":"bank","chinese":"河岸","why":""}]}`,
		`{"sentence":"The side of the river went up fast.","words":[{"word":"bank","chinese":"the side of a river","why":""}]}`},
}

func (e endpointCase) reply(lang string) string {
	if lang == "en" {
		return e.enReply
	}
	return e.zhReply
}

func (e endpointCase) prompt(lang string) string {
	if lang == "en" {
		return e.enPrompt
	}
	return e.zhPrompt
}

func (e endpointCase) body(field string) string {
	if field == "" {
		return e.request + "}"
	}
	return e.request + "," + field + "}"
}

func TestRequestOverrideBeatsTheSavedExplanationLanguage(t *testing.T) {
	for _, e := range overrideEndpoints {
		for _, tc := range []struct{ send, saved string }{{"zh-Hans", "en"}, {"en", "zh-Hans"}} {
			t.Run(e.endpoint+"/"+tc.send, func(t *testing.T) {
				o := newOverride(t, map[preferences.Key]any{preferences.ExplanationLanguage: tc.saved}, e.reply(tc.send))

				status, body := o.post(t, e.endpoint, e.body(`"explanationLanguage":"`+tc.send+`"`), "")

				if status != http.StatusOK || body["explanationLanguage"] != tc.send {
					t.Fatalf("status = %d, body = %v; want 200 answering in %s", status, body, tc.send)
				}
				if len(o.chat.Calls) != 1 || o.chat.Calls[0].System != e.prompt(tc.send) {
					t.Errorf("model calls = %+v, want one with the %s prompt", o.chat.Calls, tc.send)
				}
			})
		}
	}
}

func TestOmittedOrNullOverrideKeepsTheSavedExplanationLanguage(t *testing.T) {
	for _, e := range overrideEndpoints {
		for _, field := range []string{"", `"explanationLanguage":null`} {
			for _, saved := range []string{"zh-Hans", "en"} {
				t.Run(e.endpoint+"/"+saved+"/"+field, func(t *testing.T) {
					o := newOverride(t, map[preferences.Key]any{preferences.ExplanationLanguage: saved}, e.reply(saved))

					status, body := o.post(t, e.endpoint, e.body(field), "")

					if status != http.StatusOK || body["explanationLanguage"] != saved {
						t.Fatalf("status = %d, body = %v; want 200 answering in %s", status, body, saved)
					}
					if len(o.chat.Calls) != 1 || o.chat.Calls[0].System != e.prompt(saved) {
						t.Errorf("model calls = %+v, want one with the %s prompt", o.chat.Calls, saved)
					}
				})
			}
		}
	}
}

// pairedReply is a reply with span pairs, valid for both sentence endpoints.
func pairedReply(translated, wordGloss string) string {
	return `{"sentence":"` + translated + `","words":[{"word":"bank","chinese":"` + wordGloss + `","why":""}],` +
		`"pairs":[{"original":"The bank","translation":"` + translated + `"}]}`
}

func TestSentenceEndpointsWithAnOverrideReadOnlyTheSpanPairsRow(t *testing.T) {
	for _, endpoint := range []string{"sentence", "sentence-with-words"} {
		var e endpointCase
		for _, c := range overrideEndpoints {
			if c.endpoint == endpoint {
				e = c
			}
		}
		for _, spanPairs := range []bool{true, false} {
			name := endpoint + "/spanPairs=off"
			if spanPairs {
				name = endpoint + "/spanPairs=on"
			}
			t.Run(name, func(t *testing.T) {
				reply := e.zhReply
				if spanPairs {
					reply = pairedReply("河岸很陡。", "河岸")
				}
				o := newOverride(t, map[preferences.Key]any{preferences.SentenceSpanPairs: spanPairs}, reply)

				status, body := o.post(t, endpoint, e.body(`"explanationLanguage":"zh-Hans"`), "zh-CN,zh;q=0.9")

				if status != http.StatusOK {
					t.Fatalf("status = %d, body = %v", status, body)
				}
				if _, has := body["pairs"]; has != spanPairs {
					t.Errorf("response has pairs = %v, want %v (body %v)", has, spanPairs, body)
				}
				wantPrompt := sentence.SystemPrompt
				if endpoint == "sentence-with-words" {
					wantPrompt = sentenceword.WordsSystemPrompt
				}
				if spanPairs {
					wantPrompt = sentence.PairedSystemPrompt
					if endpoint == "sentence-with-words" {
						wantPrompt = sentenceword.PairedWordsSystemPrompt
					}
				}
				if len(o.chat.Calls) != 1 || o.chat.Calls[0].System != wantPrompt {
					t.Errorf("model calls = %+v, want one with system prompt %q", o.chat.Calls, wantPrompt)
				}
				if got := strings.Join(o.store.calls, ","); got != "LoadKey:sentenceSpanPairs" {
					t.Errorf("store calls = %q, want only LoadKey:sentenceSpanPairs", got)
				}
				if _, set := o.store.values[preferences.ExplanationLanguage]; set {
					t.Error("an explanation language was saved from Accept-Language")
				}
			})
		}
	}
}

// The control for the test above: the same header without an override does
// infer and save the language, so the middleware and inference are live.
func TestWithoutAnOverrideAcceptLanguageStillSettlesTheLanguage(t *testing.T) {
	e := overrideEndpoints[0]
	o := newOverride(t, nil, e.zhReply)

	status, body := o.post(t, e.endpoint, e.body(""), "zh-CN,zh;q=0.9")

	if status != http.StatusOK || body["explanationLanguage"] != "zh-Hans" {
		t.Fatalf("status = %d, body = %v", status, body)
	}
	if o.store.values[preferences.ExplanationLanguage] != "zh-Hans" {
		t.Errorf("saved explanation language = %v, want zh-Hans", o.store.values[preferences.ExplanationLanguage])
	}
}

func TestAnUnsupportedOverrideIsRefusedBeforeAnythingHappens(t *testing.T) {
	var logs bytes.Buffer
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	dictsample.SetEnabled(true)
	t.Cleanup(func() { dictsample.SetEnabled(false) })

	for _, e := range overrideEndpoints {
		for _, value := range []string{`"fr"`, `""`, `5`, `{}`, `true`, `["en"]`} {
			t.Run(e.endpoint+"/"+value, func(t *testing.T) {
				logs.Reset()
				o := newOverride(t, nil, e.enReply)
				// A phrase, so the sampler would log it if it ran.
				request := strings.Replace(e.request, `"word":"bank"`, `"word":"river bank"`, 1)

				status, body := o.post(t, e.endpoint, request+`,"explanationLanguage":`+value+`}`, "zh-CN")

				if status != http.StatusBadRequest || body["code"] != "invalid_value" {
					t.Fatalf("status = %d, body = %v; want 400 invalid_value", status, body)
				}
				if len(o.store.calls) != 0 {
					t.Errorf("preference store calls = %v, want none", o.store.calls)
				}
				if strings.Contains(logs.String(), "DICTSAMPLE") {
					t.Errorf("the phrase sampler ran: %s", logs.String())
				}
				if len(o.chat.Calls) != 0 || o.ledger.balances != 0 || o.ledger.settles != 0 || o.gate.checks != 0 {
					t.Errorf("model calls %d, balance reads %d, settles %d, gate checks %d; want all zero",
						len(o.chat.Calls), o.ledger.balances, o.ledger.settles, o.gate.checks)
				}
			})
		}
	}
}
