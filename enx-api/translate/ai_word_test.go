package translate

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"enx-api/dictionary"

	"github.com/gin-gonic/gin"
)

type fakeAI struct {
	res   dictionary.Result
	err   error
	words []string
	langs []dictionary.Language
}

func (f *fakeAI) DefineWithAI(_ context.Context, english, _ string, lang dictionary.Language) (dictionary.Result, error) {
	f.words = append(f.words, english)
	f.langs = append(f.langs, lang)
	return f.res, f.err
}

type fakePolicy struct{ canUse, auto bool }

func (p fakePolicy) Fallback(context.Context, string) (bool, bool) { return p.canUse, p.auto }

// fakeReviews answers every word's review state as 3 lookups, not known.
type fakeReviews struct{ read []string }

func (r *fakeReviews) CountAndKnown(_, wordID string) (int, bool, error) {
	r.read = append(r.read, wordID)
	return 3, false, nil
}

func post(t *testing.T, h gin.HandlerFunc, userID, body string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/dictionary/ai-word", strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	if userID != "" {
		c.Set("user_id", userID)
	}
	h(c)
	return w
}

func decode(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("response is not JSON: %v: %s", err, w.Body)
	}
	return body
}

// The answer carries the word's current review state; the query count is
// left to the client's POST /api/me/word-lookups (ADR-059 Decision 3).
func TestAIWordReturnsTheDefinitionAndTheCurrentReviewState(t *testing.T) {
	ai := &fakeAI{res: dictionary.Result{ID: "w1", English: "rizzler", Chinese: "n. 很有魅力的人", Source: dictionary.SourceAI, Origin: dictionary.OriginAI}}
	reviews := &fakeReviews{}
	h := newHandler(nil, nil, reviews).WithAI(ai, fakePolicy{})

	w := post(t, h.AIWord, "u1", `{"word":"Rizzler"}`)

	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	body := decode(t, w)
	word, _ := body["word"].(map[string]any)
	if body["found"] != true || word["Chinese"] != "n. 很有魅力的人" || word["Origin"] != "ai" || word["LoadCount"] != float64(3) {
		t.Fatalf("body = %+v", body)
	}
	// Source is the lookup source (ADR-040); the AI word answer has none.
	if _, ok := word["Source"]; ok {
		t.Fatalf("word = %+v, want no Source", word)
	}
	if len(reviews.read) != 1 || reviews.read[0] != "w1" {
		t.Fatalf("review state read for %v, want w1", reviews.read)
	}
	if len(ai.words) != 1 || ai.words[0] != "Rizzler" {
		t.Fatalf("defined %v, want the word normalised the way a lookup does", ai.words)
	}
}

// A definition the AI was not confident enough to store has no row: it is
// shown, but there is no review state to read.
func TestAIWordWithoutARowHasNoReviewState(t *testing.T) {
	ai := &fakeAI{res: dictionary.Result{English: "rizzler", Chinese: "n. 很有魅力的人", Source: dictionary.SourceAI, Origin: dictionary.OriginAI}}
	reviews := &fakeReviews{}
	h := newHandler(nil, nil, reviews).WithAI(ai, fakePolicy{})

	w := post(t, h.AIWord, "u1", `{"word":"rizzler"}`)

	if body := decode(t, w); body["found"] != true {
		t.Fatalf("body = %+v, want the definition shown", body)
	}
	word := decode(t, w)["word"].(map[string]any)
	if _, present := word["LoadCount"]; present {
		t.Fatalf("word = %+v, want LoadCount omitted without a row", word)
	}
	if len(reviews.read) != 0 {
		t.Fatalf("review state read for %v, want nothing for a word with no row", reviews.read)
	}
}

func TestAIWordWhenThereIsNoDefinition(t *testing.T) {
	for _, source := range []dictionary.Source{dictionary.SourceAIMiss, dictionary.SourceMiss} {
		ai := &fakeAI{res: dictionary.Result{English: "asdfgh", Source: source}}
		h := newHandler(nil, nil, &fakeReviews{}).WithAI(ai, fakePolicy{})

		w := post(t, h.AIWord, "u1", `{"word":"asdfgh"}`)

		body := decode(t, w)
		if w.Code != http.StatusOK || body["found"] != false || body["reason"] != "no_definition" || body["word"] != nil {
			t.Errorf("source %q: status %d body %+v, want found false", source, w.Code, body)
		}
	}
}

func TestAIWordErrorMapping(t *testing.T) {
	for _, tc := range []struct {
		name       string
		err        error
		wantStatus int
		wantCode   string
	}{
		{"invalid word", dictionary.ErrInvalidWord, http.StatusBadRequest, "invalid_word"},
		{"not entitled", dictionary.ErrNotEntitled, http.StatusForbidden, "not_entitled"},
		{"insufficient credit", dictionary.ErrInsufficientCredit, http.StatusPaymentRequired, "insufficient_credit"},
		{"rate limited", dictionary.ErrRateLimited, http.StatusTooManyRequests, "rate_limited"},
		{"trial daily limit", dictionary.ErrTrialLimitedPerDay, http.StatusTooManyRequests, "trial_limit_day"},
		{"trial per-minute limit", dictionary.ErrTrialLimitedPerMinute, http.StatusTooManyRequests, "trial_limit_minute"},
		{"not available", dictionary.ErrAIUnavailable, http.StatusServiceUnavailable, "ai_unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newHandler(nil, nil, &fakeReviews{}).WithAI(&fakeAI{err: tc.err}, fakePolicy{})

			w := post(t, h.AIWord, "u1", `{"word":"rizzler"}`)

			if w.Code != tc.wantStatus {
				t.Fatalf("status %d, want %d: %s", w.Code, tc.wantStatus, w.Body)
			}
			if got := decode(t, w)["code"]; got != tc.wantCode {
				t.Fatalf("code = %v, want %s", got, tc.wantCode)
			}
		})
	}
}

// A 502 says which side failed (#1153): ENX before the model was called, or
// the upstream AI service. The whole body is pinned, copy included.
func TestAIWordFailureSaysWhichSideFailed(t *testing.T) {
	internal := map[string]any{"success": false, "code": "internal_error", "message": "Something went wrong on our side. Please try again later."}
	upstream := map[string]any{"success": false, "code": "ai_upstream_failed", "message": "The AI service is having trouble right now. Please try again."}
	for _, tc := range []struct {
		name string
		err  error
		want map[string]any
	}{
		{"model failed", dictionary.ErrAIFailed, upstream},
		{"unusable reply", dictionary.ErrInvalidAIReply, upstream},
		{"ECDICT could not answer", dictionary.ErrDictionaryFailed, internal},
		{"anything else", errors.New("secret database detail"), internal},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newHandler(nil, nil, &fakeReviews{}).WithAI(&fakeAI{err: tc.err}, fakePolicy{})

			w := post(t, h.AIWord, "u1", `{"word":"rizzler"}`)

			if w.Code != http.StatusBadGateway {
				t.Fatalf("status %d, want 502: %s", w.Code, w.Body)
			}
			if got := decode(t, w); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("body = %s, want %v", w.Body, tc.want)
			}
		})
	}
}

// The daily trial limit says how long until it resets, not "tomorrow"
// (ADR-048 Decision 7).
func TestAIWordTrialDailyLimitSaysHoursUntilReset(t *testing.T) {
	h := newHandler(nil, nil, &fakeReviews{}).WithAI(&fakeAI{err: dictionary.ErrTrialLimitedPerDay}, fakePolicy{})

	w := post(t, h.AIWord, "u1", `{"word":"rizzler"}`)
	want := "You've reached today's trial limit. Try again in "
	if msg, _ := decode(t, w)["message"].(string); !strings.HasPrefix(msg, want) {
		t.Fatalf("message = %q, want it to start with %q", msg, want)
	}
}

func TestAIWordECDICTUnavailableUsesTheDictionaryNotice(t *testing.T) {
	h := newHandler(nil, nil, &fakeReviews{}).WithAI(&fakeAI{err: dictionary.ErrEcdictUnavailable}, fakePolicy{})

	if w := post(t, h.AIWord, "u1", `{"word":"rizzler"}`); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d, want 503", w.Code)
	}
}

func TestAIWordRejectsBadRequests(t *testing.T) {
	ai := &fakeAI{}
	h := newHandler(nil, nil, &fakeReviews{}).WithAI(ai, fakePolicy{})

	if w := post(t, h.AIWord, "", `{"word":"rizzler"}`); w.Code != http.StatusUnauthorized {
		t.Errorf("no user: status %d, want 401", w.Code)
	}
	for name, body := range map[string]string{"empty": ``, "not json": `word=rizzler`, "no word": `{}`, "empty word": `{"word":""}`} {
		w := post(t, h.AIWord, "u1", body)
		if w.Code != http.StatusBadRequest || decode(t, w)["code"] != "invalid_word" {
			t.Errorf("%s: status %d body %s, want 400 invalid_word", name, w.Code, w.Body)
		}
	}
	if len(ai.words) != 0 {
		t.Fatalf("a bad request reached the AI: %v", ai.words)
	}
}

// The AI request names the same words row as the lookup that missed, so it
// is normalised the same way.
func TestAIWordNormalisesTheWordLikeALookup(t *testing.T) {
	ai := &fakeAI{res: dictionary.Result{English: "riler", Source: dictionary.SourceAIMiss}}
	h := newHandler(nil, nil, &fakeReviews{}).WithAI(ai, fakePolicy{})

	post(t, h.AIWord, "u1", `{"word":"ri22ler"}`)

	if len(ai.words) != 1 || ai.words[0] != "riler" {
		t.Fatalf("AI asked for %v, want [riler]", ai.words)
	}
}

func TestAIWordIsUnavailableUntilWiredUp(t *testing.T) {
	h := newHandler(nil, nil, &fakeReviews{})

	if w := post(t, h.AIWord, "u1", `{"word":"rizzler"}`); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d, want 503 when the AI fallback is not wired", w.Code)
	}
}

// The lookup that missed tells the client what the fallback offers.
func TestLookupMissOffersTheAIFallback(t *testing.T) {
	for _, tc := range []struct {
		name        string
		policy      AIPolicy
		wantPresent bool
		wantCanUse  bool
		wantAuto    bool
	}{
		{"subscriber", fakePolicy{canUse: true, auto: true}, true, true, true},
		{"top-up only", fakePolicy{canUse: true}, true, true, false},
		{"free user", fakePolicy{}, true, false, false},
		{"fallback not wired", nil, false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newHandler(fakeResolver{res: dictionary.Result{English: "rizzler", Source: dictionary.SourceMiss}}, &fakeMeter{}, &fakeReviews{})
			if tc.policy != nil {
				h.WithAI(&fakeAI{}, tc.policy)
			}
			gin.SetMode(gin.TestMode)
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodGet, "/api/word/rizzler", nil)
			c.Set("user_id", "u1")
			c.Params = gin.Params{{Key: "word", Value: "rizzler"}}

			h.TranslateByWord(c)

			body := decode(t, w)
			raw, present := body["AIFallback"]
			if present != tc.wantPresent {
				t.Fatalf("AIFallback present = %v, want %v: %+v", present, tc.wantPresent, body)
			}
			fallback, _ := raw.(map[string]any)
			if present && (fallback["CanUse"] != tc.wantCanUse || fallback["Auto"] != tc.wantAuto) {
				t.Fatalf("AIFallback = %+v, want CanUse=%v Auto=%v", fallback, tc.wantCanUse, tc.wantAuto)
			}
		})
	}
}

func TestLookupHitDoesNotMentionTheAIFallback(t *testing.T) {
	h := newHandler(fakeResolver{res: dictionary.Result{ID: "w1", English: "run", Chinese: "v. 跑", Source: dictionary.SourceLocal, Origin: dictionary.OriginECDICT}}, &fakeMeter{}, &fakeReviews{}).
		WithAI(&fakeAI{}, fakePolicy{canUse: true, auto: true})
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/word/run", nil)
	c.Set("user_id", "u1")
	c.Params = gin.Params{{Key: "word", Value: "run"}}

	h.TranslateByWord(c)

	body := decode(t, w)
	if _, present := body["AIFallback"]; present || body["Chinese"] != "v. 跑" {
		t.Fatalf("body = %+v, want a plain hit with no fallback offer", body)
	}
}

// ADR-098: a failed language read is 503, never a Chinese answer by default.
func TestAIWordRefusesWhenTheExplanationLanguageCannotBeRead(t *testing.T) {
	ai := &fakeAI{}
	h := newHandler(nil, nil, &fakeReviews{}).WithAI(ai, nil).WithExplanationLanguages(failingLanguages{})

	w := post(t, h.AIWord, "u1", `{"word":"rizzler"}`)

	if w.Code != http.StatusServiceUnavailable || decode(t, w)["code"] != "ai_unavailable" || len(ai.words) != 0 {
		t.Fatalf("status %d body %s, asked %v; want ai_unavailable and no AI call", w.Code, w.Body, ai.words)
	}
}

type fixedLanguages struct{ lang dictionary.Language }

func (f fixedLanguages) ExplanationLanguage(context.Context, string) (dictionary.Language, error) {
	return f.lang, nil
}

func TestAIWordInEnglishReturnsSensesAndExplanationLanguage(t *testing.T) {
	ai := &fakeAI{res: dictionary.Result{
		ID: "w1", English: "rizzler", Source: dictionary.SourceAI, Origin: dictionary.OriginAI,
		Definition: &dictionary.EnglishDefinition{Senses: []dictionary.Sense{
			{POS: "noun", Gloss: "A stylish person.", Example: "He is a rizzler."},
		}},
	}}
	h := newHandler(nil, nil, &fakeReviews{}).WithAI(ai, fakePolicy{}).
		WithExplanationLanguages(fixedLanguages{lang: dictionary.LanguageEnglish})

	w := post(t, h.AIWord, "u1", `{"word":"rizzler"}`)

	body := decode(t, w)
	word, _ := body["word"].(map[string]any)
	if w.Code != http.StatusOK || body["found"] != true {
		t.Fatalf("status %d body %s", w.Code, w.Body)
	}
	if word["ExplanationLanguage"] != "en" || word["Origin"] != "ai" || word["Source"] != "ai" {
		t.Fatalf("word = %+v", word)
	}
	if word["Chinese"] != "" || word["Pronunciation"] != "" {
		t.Fatalf("want empty Chinese/Pronunciation, got %+v", word)
	}
	senses, _ := word["Senses"].([]any)
	if len(senses) != 1 {
		t.Fatalf("Senses = %+v", word["Senses"])
	}
	if len(ai.langs) != 1 || ai.langs[0] != dictionary.LanguageEnglish {
		t.Fatalf("langs = %v", ai.langs)
	}
}

// ADR-128 Decision 3: a request-level explanationLanguage overrides the
// preference for this request, and the word names the language actually used.
func TestAIWordExplanationLanguageOverridesThePreference(t *testing.T) {
	cases := []struct {
		name, body string
		preferred  dictionary.Language
		want       dictionary.Language
	}{
		{"en over zh-Hans", `{"word":"rizzler","explanationLanguage":"en"}`, dictionary.LanguageZhHans, dictionary.LanguageEnglish},
		{"zh-Hans over en", `{"word":"rizzler","explanationLanguage":"zh-Hans"}`, dictionary.LanguageEnglish, dictionary.LanguageZhHans},
		{"absent follows zh-Hans", `{"word":"rizzler"}`, dictionary.LanguageZhHans, dictionary.LanguageZhHans},
		{"absent follows en", `{"word":"rizzler"}`, dictionary.LanguageEnglish, dictionary.LanguageEnglish},
		{"null follows the preference", `{"word":"rizzler","explanationLanguage":null}`, dictionary.LanguageEnglish, dictionary.LanguageEnglish},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ai := &fakeAI{res: dictionary.Result{ID: "w1", English: "rizzler", Chinese: "n. 很有魅力的人", Source: dictionary.SourceAI, Origin: dictionary.OriginAI}}
			h := newHandler(nil, nil, &fakeReviews{}).WithAI(ai, fakePolicy{}).
				WithExplanationLanguages(fixedLanguages{lang: tc.preferred})

			w := post(t, h.AIWord, "u1", tc.body)

			word, _ := decode(t, w)["word"].(map[string]any)
			if w.Code != http.StatusOK || word["ExplanationLanguage"] != string(tc.want) {
				t.Fatalf("status %d body %s; want ExplanationLanguage %q", w.Code, w.Body, tc.want)
			}
			if len(ai.langs) != 1 || ai.langs[0] != tc.want {
				t.Fatalf("AI asked in %v, want %q", ai.langs, tc.want)
			}
		})
	}
}

func TestAIWordRejectsAnUnsupportedExplanationLanguage(t *testing.T) {
	for _, value := range []string{`"fr"`, `true`} {
		ai := &fakeAI{}
		h := newHandler(nil, nil, &fakeReviews{}).WithAI(ai, fakePolicy{})

		w := post(t, h.AIWord, "u1", `{"word":"rizzler","explanationLanguage":`+value+`}`)

		if w.Code != http.StatusBadRequest || decode(t, w)["code"] != "invalid_value" || len(ai.words) != 0 {
			t.Fatalf("%s: status %d body %s, asked %v; want 400 invalid_value and no AI call", value, w.Code, w.Body, ai.words)
		}
	}
}

func TestAIWordInEnglishReturnsAWiktionaryReCheckHit(t *testing.T) {
	ai := &fakeAI{res: dictionary.Result{
		ID: "w1", English: "run", Source: dictionary.SourceWiktionary, Origin: dictionary.OriginWiktionary,
		Definition: &dictionary.EnglishDefinition{
			LemmaNote: "past tense of go", PronunciationUS: "/rʌn/",
			Senses: []dictionary.Sense{{POS: "verb", Gloss: "To move.", Example: "I run."}},
		},
	}}
	h := newHandler(nil, nil, &fakeReviews{}).WithAI(ai, fakePolicy{}).
		WithExplanationLanguages(fixedLanguages{lang: dictionary.LanguageEnglish})

	w := post(t, h.AIWord, "u1", `{"word":"run"}`)

	word := decode(t, w)["word"].(map[string]any)
	if word["Origin"] != "wiktionary" || word["LemmaNote"] != "past tense of go" || word["PronunciationUS"] != "/rʌn/" {
		t.Fatalf("word = %+v", word)
	}
}

func TestAIWordWiktionaryUnavailableIsAiUnavailable(t *testing.T) {
	h := newHandler(nil, nil, &fakeReviews{}).WithAI(&fakeAI{err: dictionary.ErrWiktionaryUnavailable}, fakePolicy{}).
		WithExplanationLanguages(fixedLanguages{lang: dictionary.LanguageEnglish})

	w := post(t, h.AIWord, "u1", `{"word":"rizzler"}`)
	if w.Code != http.StatusServiceUnavailable || decode(t, w)["code"] != "ai_unavailable" {
		t.Fatalf("status %d body %s", w.Code, w.Body)
	}
}
