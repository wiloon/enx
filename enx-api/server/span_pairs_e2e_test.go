package server

import (
	"encoding/json"
	"net/http"
	"testing"

	"enx-api/config"
	"enx-api/schema"
	"enx-api/utils/sqlitex"
)

// The stored sentenceSpanPairs preference reaches both sentence endpoints
// through the production wiring (ADR-103 Decision 5).
// creditedSentenceEnv serves the sentence endpoints from a stub model that
// answers reply, and returns the server, a signed-in user's token and that
// user's id; the user holds 25 credit. edit adjusts the config first.
func creditedSentenceEnv(t *testing.T, reply string, edit ...func(*config.Config)) (base, token, userID string) {
	t.Helper()
	model := fakeDeepSeek(t, reply)
	cfg := noTrialConfig()
	cfg.Stripe.Costs.Translate = config.TokenPrice{WeightIn: 1, WeightOut: 3, Divisor: 100}
	cfg.SentenceTranslate.Provider = "deepseek"
	cfg.SentenceTranslate.DeepSeek = config.OpenAICompatible{APIKey: "test-key", BaseURL: model.URL}
	for _, apply := range edit {
		apply(cfg)
	}
	base, _, token = adminDictEnvWithConfig(t, cfg)
	userID = signedInUserID(t, base, token, nonAdminSub)
	if err := sqlitex.DB.Create(&schema.CreditAccount{UserId: userID, TopupBalance: 25, UpdatedAt: 1}).Error; err != nil {
		t.Fatal(err)
	}
	return base, token, userID
}

func TestE2E_SentenceSpanPairsFollowTheStoredPreference(t *testing.T) {
	base, token, _ := creditedSentenceEnv(t, `{"sentence":"你好，世界。","words":[],"pairs":[{"original":"Hello","translation":"你好"}]}`)
	// The model's reply is Chinese, so the user explains in Chinese.
	setExplanationLanguage(t, base, token, "zh-Hans")
	endpoints := map[string]map[string]any{
		"/api/translate/sentence":            {"sentence": "Hello world."},
		"/api/translate/sentence-with-words": {"sentence": "Hello world.", "words": []map[string]string{{"word": "world"}}},
	}

	for path, body := range endpoints {
		code, got := doJSONBody(t, http.MethodPost, base+path, token, body)
		if _, ok := got["pairs"]; code != http.StatusOK || ok {
			t.Errorf("unset: POST %s: code=%d body=%+v, want 200 without pairs", path, code, got)
		}
	}

	code, got := doJSONBody(t, http.MethodPut, base+"/api/me/preferences", token, map[string]any{"sentenceSpanPairs": true})
	if code != http.StatusOK {
		t.Fatalf("PUT preferences: code=%d body=%+v", code, got)
	}

	for path, body := range endpoints {
		code, got := doJSONBody(t, http.MethodPost, base+path, token, body)
		pairs, err := json.Marshal(got["pairs"])
		if err != nil {
			t.Fatal(err)
		}
		if code != http.StatusOK || string(pairs) != `[{"original":"Hello","translation":"你好"}]` {
			t.Errorf("on: POST %s: code=%d body=%+v, want 200 with the pair", path, code, got)
		}
	}
}
