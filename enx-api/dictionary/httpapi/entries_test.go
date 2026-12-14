package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"enx-api/dictionary"

	"github.com/gin-gonic/gin"
)

type stubLanguages struct{ err error }

func (s stubLanguages) ExplanationLanguage(context.Context, string) (dictionary.Language, error) {
	return dictionary.LanguageZhHans, s.err
}

type stubResolver map[string]dictionary.Result

// Resolve answers without the lemma; only ResolveWithLemma keeps it.
func (s stubResolver) Resolve(ctx context.Context, english, userID string, lang dictionary.Language) (dictionary.Result, error) {
	res, err := s.ResolveWithLemma(ctx, english, userID, lang)
	res.Lemma = ""
	return res, err
}

func (s stubResolver) ResolveWithLemma(_ context.Context, english, _ string, _ dictionary.Language) (dictionary.Result, error) {
	if res, ok := s[english]; ok {
		return res, nil
	}
	return dictionary.Result{English: english, Source: dictionary.SourceMiss}, nil
}

type stubMeter struct {
	charged []int
	err     error
}

func (m *stubMeter) Charge(_ context.Context, _ string, n int) error {
	m.charged = append(m.charged, n)
	return m.err
}

type stubPolicy struct{}

func (stubPolicy) Fallback(context.Context, string) (bool, bool) { return true, false }

type freeTier struct{}

func (freeTier) IsActiveSubscriber(context.Context, string) (bool, error) { return false, nil }
func (freeTier) TopupBalance(context.Context, string) (int64, error)      { return 0, nil }

var resolved = stubResolver{
	"ran":      {ID: "w-run", English: "run", Pronunciation: "ræn", Chinese: "v. 跑", Source: dictionary.SourceEcdict, Origin: dictionary.OriginECDICT},
	"uncached": {English: "uncached", Chinese: "未缓存", Source: dictionary.SourceEcdict, Origin: dictionary.OriginECDICT},
	"slow":     {English: "slow", Source: dictionary.SourceTimeout},
}

// serveEntries sends body with contentType as userID to a router wired like
// production's QUERY route and returns the recorder.
func serveEntries(t *testing.T, meter *stubMeter, userID, contentType, body string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	h := NewHandler(dictionary.NewEntries(resolved, meter, stubPolicy{}, nil, stubLanguages{}), freeTier{})
	r := gin.New()
	r.Use(func(c *gin.Context) {
		if userID != "" {
			c.Set("user_id", userID)
		}
	})
	r.Handle("QUERY", "/api/dictionary/entries", h.Entries)
	w := httptest.NewRecorder()
	req := httptest.NewRequest("QUERY", "/api/dictionary/entries", strings.NewReader(body))
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	r.ServeHTTP(w, req)
	return w
}

func TestEntriesAnswersEachWordUnderItsRequestedForm(t *testing.T) {
	meter := &stubMeter{}

	w := serveEntries(t, meter, "u1", "application/json", `{"words":["ran","uncached","zzxqv","slow"]}`)

	if w.Code != http.StatusOK || w.Header().Get("Accept-Query") != "application/json" {
		t.Fatalf("got %d, Accept-Query %q (body=%s); want 200 and application/json", w.Code, w.Header().Get("Accept-Query"), w.Body)
	}
	var got []map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode %s: %v", w.Body, err)
	}
	want := []map[string]any{
		{"Word": "ran", "Status": "found", "ExplanationLanguage": "zh-Hans", "Id": "w-run", "English": "run", "Pronunciation": "ræn", "Chinese": "v. 跑", "WordType": float64(0), "Origin": "ecdict", "Source": "ecdict"},
		{"Word": "uncached", "Status": "found", "ExplanationLanguage": "zh-Hans", "English": "uncached", "Pronunciation": "", "Chinese": "未缓存", "WordType": float64(0), "Origin": "ecdict", "Source": "ecdict"},
		{"Word": "zzxqv", "Status": "not_found", "ExplanationLanguage": "zh-Hans", "AIFallback": map[string]any{"CanUse": true, "Auto": false}},
		{"Word": "slow", "Status": "failed", "ExplanationLanguage": "zh-Hans"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		g, _ := json.Marshal(got[i])
		e, _ := json.Marshal(want[i])
		if string(g) != string(e) {
			t.Errorf("result %d = %s, want %s", i, g, e)
		}
	}
	if len(meter.charged) != 1 || meter.charged[0] != 4 {
		t.Fatalf("charges %v, want [4]", meter.charged)
	}
}

// RFC 10008: a QUERY whose content type is not JSON is refused before the
// body is read.
func TestEntriesRequiresAJSONContentType(t *testing.T) {
	for _, contentType := range []string{"", "text/plain"} {
		meter := &stubMeter{}

		w := serveEntries(t, meter, "u1", contentType, `{"words":["ran"]}`)

		if w.Code != http.StatusUnsupportedMediaType || len(meter.charged) != 0 {
			t.Errorf("content type %q: got %d with charges %v, want 415 and none", contentType, w.Code, meter.charged)
		}
	}
}

func TestEntriesRejectsABadBodyWith400AndNoCharge(t *testing.T) {
	for _, body := range []string{
		`not json`,
		`{}`,
		`{"words":[]}`,
		`{"words":["good morning"]}`,
		`{"words":["42"]}`,
		`{"words":[` + strings.TrimSuffix(strings.Repeat(`"ran",`, 101), ",") + `]}`,
	} {
		meter := &stubMeter{}

		w := serveEntries(t, meter, "u1", "application/json", body)

		if w.Code != http.StatusBadRequest || len(meter.charged) != 0 {
			t.Errorf("body %.40s: got %d with charges %v, want 400 and none", body, w.Code, meter.charged)
		}
	}
}

func TestEntriesOverQuotaAnswersTheLookupQuota429(t *testing.T) {
	w := serveEntries(t, &stubMeter{err: dictionary.ErrQuotaExceeded}, "u1", "application/json", `{"words":["ran"]}`)

	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body %q: %v", w.Body.String(), err)
	}
	if w.Code != http.StatusTooManyRequests || body["code"] != "lookup_quota_exceeded" {
		t.Fatalf("got %d %s, want 429 lookup_quota_exceeded", w.Code, w.Body)
	}
	if body["upgrade"] != true {
		t.Fatalf("upgrade = %v, want true for a confirmed free user", body["upgrade"])
	}
	const wantMessage = "Daily dictionary lookup limit reached. Upgrade to Catglish Pro for a much higher daily limit."
	if body["message"] != wantMessage {
		t.Fatalf("message = %q, want %q", body["message"], wantMessage)
	}
}

type unknownTier struct{}

func (unknownTier) IsActiveSubscriber(context.Context, string) (bool, error) {
	return false, errors.New("db down")
}
func (unknownTier) TopupBalance(context.Context, string) (int64, error) { return 0, nil }

// topupTier is a user with no subscription: only the top-up balance read
// decides the tier.
type topupTier struct {
	balance int64
	err     error
}

func (topupTier) IsActiveSubscriber(context.Context, string) (bool, error) { return false, nil }
func (s topupTier) TopupBalance(context.Context, string) (int64, error) {
	return s.balance, s.err
}

// ADR-143: a top-up balance puts a user on the paid tier, and an unreadable
// one leaves the tier unknown. Neither is upsold.
func TestQuotaRefusalByTopupBalance(t *testing.T) {
	for _, tc := range []struct {
		name        string
		tier        topupTier
		wantMessage string
		wantUpgrade bool
	}{
		{"top-up only", topupTier{balance: 1}, "Daily dictionary lookup limit reached. That is unusually high for a paid account -- please contact support.", false},
		{"overdrawn", topupTier{balance: -1}, "Daily dictionary lookup limit reached. Upgrade to Catglish Pro for a much higher daily limit.", true},
		{"balance read fails", topupTier{err: errors.New("db down")}, "Daily dictionary lookup limit reached. Please try again tomorrow.", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gin.SetMode(gin.TestMode)
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)

			RespondQuotaExceeded(c, "u1", tc.tier)

			var body map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode body %q: %v", w.Body.String(), err)
			}
			if body["message"] != tc.wantMessage {
				t.Errorf("message = %q, want %q", body["message"], tc.wantMessage)
			}
			if _, upgrade := body["upgrade"]; upgrade != tc.wantUpgrade {
				t.Errorf("upgrade present = %v, want %v (body=%s)", upgrade, tc.wantUpgrade, w.Body)
			}
		})
	}
}

// A failed subscription check leaves the tier unknown: no upsell (ADR-029
// Decision 5).
func TestQuotaRefusalWithAnUnknownTierDoesNotUpsell(t *testing.T) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)

	RespondQuotaExceeded(c, "u1", unknownTier{})

	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body %q: %v", w.Body.String(), err)
	}
	const wantMessage = "Daily dictionary lookup limit reached. Please try again tomorrow."
	if w.Code != http.StatusTooManyRequests || body["code"] != "lookup_quota_exceeded" || body["message"] != wantMessage {
		t.Fatalf("got %d %s, want 429 lookup_quota_exceeded and message %q", w.Code, w.Body, wantMessage)
	}
	if _, present := body["upgrade"]; present {
		t.Fatalf("upgrade present: %s", w.Body)
	}
}

func TestEntriesRejectsAnUnauthenticatedRequest(t *testing.T) {
	meter := &stubMeter{}

	w := serveEntries(t, meter, "", "application/json", `{"words":["ran"]}`)

	if w.Code != http.StatusUnauthorized || len(meter.charged) != 0 {
		t.Fatalf("got %d with charges %v, want 401 and none", w.Code, meter.charged)
	}
}

func TestEntriesFoundSource(t *testing.T) {
	for _, source := range []dictionary.Source{dictionary.SourceLocal, dictionary.SourceEcdict} {
		t.Run(string(source), func(t *testing.T) {
			resolver := stubResolver{"run": {ID: "w-run", English: "run", Chinese: "v. 跑", Source: source}}
			h := NewHandler(dictionary.NewEntries(resolver, &stubMeter{}, stubPolicy{}, nil, stubLanguages{}), freeTier{})
			gin.SetMode(gin.TestMode)
			r := gin.New()
			r.Use(func(c *gin.Context) { c.Set("user_id", "u1") })
			r.Handle("QUERY", "/api/dictionary/entries", h.Entries)
			req := httptest.NewRequest("QUERY", "/api/dictionary/entries", strings.NewReader(`{"words":["run"]}`))
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			var got []map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if w.Code != 200 || len(got) != 1 || got[0]["Source"] != string(source) {
				t.Fatalf("got %d %s; want Source %s", w.Code, w.Body, source)
			}
		})
	}
}

// ADR-129: ExplanationLanguage is left out only when it could not be read.
func TestEntriesOmitsAnUnreadableExplanationLanguage(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := NewHandler(dictionary.NewEntries(resolved, &stubMeter{}, stubPolicy{}, nil, stubLanguages{err: errors.New("db down")}), freeTier{})
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set("user_id", "u1") })
	r.Handle("QUERY", "/api/dictionary/entries", h.Entries)
	w := httptest.NewRecorder()
	req := httptest.NewRequest("QUERY", "/api/dictionary/entries", strings.NewReader(`{"words":["ran"]}`))
	req.Header.Set("Content-Type", "application/json")

	r.ServeHTTP(w, req)

	if body := w.Body.String(); w.Code != http.StatusOK || body != `[{"Word":"ran","Status":"failed"}]` {
		t.Fatalf("got %d %s, want failed with no ExplanationLanguage", w.Code, body)
	}
}

// serveLanguageEntries sends body to Entries on the QUERY route or its POST
// fallback.
func serveLanguageEntries(entries EntriesLookup, method, body string) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	h := NewHandler(entries, freeTier{})
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set("user_id", "u1") })
	path := "/api/dictionary/entries"
	if method == http.MethodPost {
		path += "/query"
	}
	r.Handle(method, path, h.Entries)
	w := httptest.NewRecorder()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	return w
}

// ADR-103 Decision 1: a request may name the explanation language; omitted
// and null keep the user's preference (zh-Hans here).
func TestEntriesAnswersInTheRequestedExplanationLanguage(t *testing.T) {
	for _, method := range []string{"QUERY", http.MethodPost} {
		for _, tc := range []struct {
			name, field, want string
			preferenceErr     error
		}{
			{name: "omitted", field: ``, want: "zh-Hans"},
			{name: "null", field: `,"explanationLanguage":null`, want: "zh-Hans"},
			{name: "en", field: `,"explanationLanguage":"en"`, want: "en"},
			{name: "zh-Hans", field: `,"explanationLanguage":"zh-Hans"`, want: "zh-Hans"},
			{name: "en with an unreadable preference", field: `,"explanationLanguage":"en"`, want: "en", preferenceErr: errors.New("db down")},
		} {
			t.Run(method+" "+tc.name, func(t *testing.T) {
				entries := dictionary.NewEntries(resolved, &stubMeter{}, stubPolicy{}, nil, stubLanguages{err: tc.preferenceErr})

				w := serveLanguageEntries(entries, method, `{"words":["ran"]`+tc.field+`}`)

				var got []map[string]any
				if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
					t.Fatalf("decode %s: %v", w.Body, err)
				}
				if w.Code != http.StatusOK || len(got) != 1 || got[0]["Status"] != "found" || got[0]["ExplanationLanguage"] != tc.want {
					t.Fatalf("got %d %s, want found in %s", w.Code, w.Body, tc.want)
				}
			})
		}
	}
}

// ADR-079 Decision 1: includeLemma asks for the base form, in either
// language; a result without one has no Lemma field.
func TestEntriesAnswersTheLemmaWhenAsked(t *testing.T) {
	definitions := stubResolver{
		"superseded": {ID: "w1", English: "superseded", Chinese: "v. 取代", Source: dictionary.SourceLocal, Lemma: "supersede"},
		"ran":        {ID: "w2", English: "ran", Source: dictionary.SourceWiktionary, Definition: &dictionary.EnglishDefinition{LemmaNote: "past tense of run"}, Lemma: "run"},
		"run":        {ID: "w3", English: "run", Chinese: "v. 跑", Source: dictionary.SourceLocal},
	}
	for _, method := range []string{"QUERY", http.MethodPost} {
		for name, tc := range map[string]struct {
			body string
			want any // nil: no Lemma field
		}{
			"zh-Hans":       {body: `{"words":["superseded"],"includeLemma":true}`, want: "supersede"},
			"en":            {body: `{"words":["ran"],"includeLemma":true,"explanationLanguage":"en"}`, want: "run"},
			"no lemma":      {body: `{"words":["run"],"includeLemma":true}`},
			"omitted":       {body: `{"words":["superseded"]}`},
			"false":         {body: `{"words":["superseded"],"includeLemma":false}`},
			"several words": {body: `{"words":["superseded","superseded"],"includeLemma":true}`},
		} {
			t.Run(method+" "+name, func(t *testing.T) {
				entries := dictionary.NewEntries(definitions, &stubMeter{}, stubPolicy{}, nil, stubLanguages{})

				w := serveLanguageEntries(entries, method, tc.body)

				var got []map[string]any
				if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
					t.Fatalf("decode %s: %v", w.Body, err)
				}
				if w.Code != http.StatusOK || len(got) != 1 || got[0]["Status"] != "found" {
					t.Fatalf("got %d %s, want one found result", w.Code, w.Body)
				}
				if lemma, present := got[0]["Lemma"]; lemma != tc.want || present != (tc.want != nil) {
					t.Fatalf("got %s, want Lemma %v", w.Body, tc.want)
				}
			})
		}
	}
}

// ADR-103 Decision 1: any other value is refused before the lookup starts, so
// nothing is charged or resolved.
func TestEntriesRejectsAnUnsupportedExplanationLanguage(t *testing.T) {
	for _, method := range []string{"QUERY", http.MethodPost} {
		for _, value := range []string{`"zh-Hant"`, `"EN"`, `""`, `1`, `true`, `["en"]`, `{}`} {
			t.Run(method+" "+value, func(t *testing.T) {
				meter := &stubMeter{}
				entries := dictionary.NewEntries(resolved, meter, stubPolicy{}, nil, stubLanguages{})

				w := serveLanguageEntries(entries, method, `{"words":["ran"],"explanationLanguage":`+value+`}`)

				var got map[string]any
				if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
					t.Fatalf("decode %s: %v", w.Body, err)
				}
				message, _ := got["message"].(string)
				if w.Code != http.StatusBadRequest || got["success"] != false || got["code"] != "invalid_value" || message == "" {
					t.Fatalf("got %d %s, want 400 invalid_value with a message", w.Code, w.Body)
				}
				if len(meter.charged) != 0 {
					t.Fatalf("charges %v, want none", meter.charged)
				}
			})
		}
	}
}
func (freeTier) BetaBalance(context.Context, string) (int64, error)    { return 0, nil }
func (unknownTier) BetaBalance(context.Context, string) (int64, error) { return 0, nil }
func (topupTier) BetaBalance(context.Context, string) (int64, error)   { return 0, nil }
