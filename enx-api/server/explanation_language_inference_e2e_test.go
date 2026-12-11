package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"

	"enx-api/config"
	"enx-api/utils/sqlitex"
)

// ADR-129 Decision 2 through the production wiring: the first request that
// reads the explanation language infers it from Accept-Language and stores it.

// requestAccepting is doJSONBody that sends an Accept-Language header ("" sends none).
func requestAccepting(t *testing.T, method, url, token, acceptLanguage string, payload any) (int, map[string]any) {
	t.Helper()
	var body bytes.Buffer
	if payload != nil {
		if err := json.NewEncoder(&body).Encode(payload); err != nil {
			t.Fatal(err)
		}
	}
	req, err := http.NewRequest(method, url, &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if acceptLanguage != "" {
		req.Header.Set("Accept-Language", acceptLanguage)
	}
	// Its own client: the shared one adds a Chinese Accept-Language.
	resp, err := (&http.Client{}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var decoded map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&decoded)
	return resp.StatusCode, decoded
}

// storedExplanationLanguage is the user's stored explanationLanguage ("" when unset).
func storedExplanationLanguage(t *testing.T, userID string) string {
	t.Helper()
	var rows []sqlitex.UserPreference
	if err := sqlitex.DB.Where("user_id = ? AND key = ?", userID, "explanationLanguage").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) == 0 {
		return ""
	}
	var value string
	if err := json.Unmarshal([]byte(rows[0].Value), &value); err != nil {
		t.Fatal(err)
	}
	return value
}

func explanationLanguageView(t *testing.T, body map[string]any) map[string]any {
	t.Helper()
	view, ok := body["explanationLanguage"].(map[string]any)
	if !ok {
		t.Fatalf("no explanationLanguage in %v", body)
	}
	return view
}

func TestE2E_PreferencesInferTheExplanationLanguageOnce(t *testing.T) {
	base, _, token := adminDictEnv(t)
	code, body := requestAccepting(t, http.MethodGet, base+"/api/me/preferences", token, "", nil)
	if view := explanationLanguageView(t, body); code != http.StatusOK || view["value"] != nil || view["effective"] != "en" {
		t.Fatalf("no header: %d %v, want unset and answered in en", code, view)
	}
	userID := signedInUserID(t, base, token, nonAdminSub)
	if got := storedExplanationLanguage(t, userID); got != "" {
		t.Fatalf("no header stored %q, want nothing", got)
	}

	_, body = requestAccepting(t, http.MethodGet, base+"/api/me/preferences", token, "zh-CN,zh;q=0.9,en;q=0.8", nil)
	if view := explanationLanguageView(t, body); view["value"] != "zh-Hans" || view["effective"] != "zh-Hans" {
		t.Fatalf("zh-CN: %v, want zh-Hans as value and effective", view)
	}

	_, body = requestAccepting(t, http.MethodGet, base+"/api/me/preferences", token, "en-US,en;q=0.9", nil)
	if view := explanationLanguageView(t, body); view["value"] != "zh-Hans" || view["effective"] != "zh-Hans" {
		t.Fatalf("later en-US: %v, want the stored zh-Hans unchanged", view)
	}
}

func TestE2E_FirstDictionaryLookupInfersFromTheHeader(t *testing.T) {
	base, _, token := adminDictEnv(t)

	results := entriesRawAccepting(t, base, token, "en-US", `{"words":["hello"]}`)
	if results[0]["ExplanationLanguage"] != "en" {
		t.Fatalf("lookup: %v, want ExplanationLanguage en", results[0])
	}
	if got := storedExplanationLanguage(t, userIDOf(t, nonAdminSub)); got != "en" {
		t.Fatalf("stored %q, want en", got)
	}
}

func TestE2E_FirstSentenceTranslationInfersFromTheHeader(t *testing.T) {
	for _, tc := range []struct {
		name, reply, header, want, stored string
	}{
		{"zh-CN header", `{"sentence":"你好，世界。","words":[]}`, "zh-CN", "zh-Hans", "zh-Hans"},
		{"no usable header", `{"sentence":"Greetings to the world.","words":[]}`, "", "en", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model := fakeDeepSeek(t, tc.reply)
			cfg := noTrialConfig()
			cfg.Stripe.Costs.Translate = config.TokenPrice{WeightIn: 1, WeightOut: 3, Divisor: 100}
			cfg.SentenceTranslate.Provider = "deepseek"
			cfg.SentenceTranslate.DeepSeek = config.OpenAICompatible{APIKey: "test-key", BaseURL: model.URL}
			base, _, token := adminDictEnvWithConfig(t, cfg)
			userID := signedInUserID(t, base, token, nonAdminSub)
			if err := sqlitex.DB.Create(&sqlitex.CreditAccount{UserId: userID, TopupBalance: 25, UpdatedAt: 1}).Error; err != nil {
				t.Fatal(err)
			}
			code, body := requestAccepting(t, http.MethodPost, base+"/api/translate/sentence", token, tc.header, map[string]any{"sentence": "Hello world."})
			if code != http.StatusOK || body["explanationLanguage"] != tc.want {
				t.Fatalf("POST: %d %v, want 200 explanationLanguage %q", code, body, tc.want)
			}
			if got := storedExplanationLanguage(t, userID); got != tc.stored {
				t.Fatalf("stored %q, want %q", got, tc.stored)
			}
		})
	}
}
