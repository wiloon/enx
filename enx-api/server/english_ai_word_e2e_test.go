package server

import (
	"net/http"
	"reflect"
	"testing"

	"enx-api/config"
	"enx-api/utils/sqlitex"
	"enx-api/wiktionarybuild/wiktionarytest"
)

// ADR-098 Decision 5 end to end: Wiktionary misses a word that has a words row,
// the AI defines it in English, and the senses are cached under the row's id, so
// asking again answers from the application database without the model.
func TestE2E_EnglishAIWordCachesDefinition(t *testing.T) {
	model := fakeDeepSeek(t, `{"is_word": true, "quality": 9, "senses": [{"pos": "noun", "gloss": "A person with a lot of charm.", "example": "He is a real charmer."}]}`)
	cfg := noTrialConfig()
	cfg.Stripe.Costs.DefineWord = config.TokenPrice{WeightIn: 1, WeightOut: 3, Divisor: 3000}
	cfg.SentenceTranslate.Provider = "deepseek"
	cfg.SentenceTranslate.DeepSeek = config.OpenAICompatible{APIKey: "test-key", BaseURL: model.URL}
	cfg.Wiktionary.DBPath = wiktionarytest.Create(t,
		`{"word":"hello","lang_code":"en","pos":"intj","senses":[{"glosses":["A greeting."]}]}`,
	)
	base, _, token := adminDictEnvWithConfig(t, cfg)
	const wordID = "e2e-english-ai-rizzler"
	t.Cleanup(func() {
		sqlitex.DB.Exec("DELETE FROM ai_english_definitions WHERE word_id = ?", wordID)
		sqlitex.DB.Exec("DELETE FROM words WHERE id = ?", wordID)
		sqlitex.DB.Exec("DELETE FROM credit_accounts")
		sqlitex.DB.Exec("DELETE FROM credit_transactions")
	})
	setExplanationLanguage(t, base, token, "en")
	var userID string
	if err := sqlitex.DB.Raw("SELECT id FROM users WHERE auth_subject = ?", nonAdminSub).Scan(&userID).Error; err != nil || userID == "" {
		t.Fatalf("user id = %q, %v", userID, err)
	}
	if err := sqlitex.DB.Create(&sqlitex.CreditAccount{UserId: userID, TopupBalance: 25, UpdatedAt: 1}).Error; err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.DB.Create(&sqlitex.Word{Id: wordID, English: "rizzler", CreatedAt: 1, UpdatedAt: 1}).Error; err != nil {
		t.Fatal(err)
	}

	wantSenses := []any{map[string]any{"pos": "noun", "gloss": "A person with a lot of charm.", "example": "He is a real charmer."}}
	ask := func() {
		t.Helper()
		code, body := doJSONBody(t, http.MethodPost, base+"/api/dictionary/ai-word", token, map[string]string{"word": "rizzler"})
		word, _ := body["word"].(map[string]any)
		if code != http.StatusOK || body["found"] != true || word["Id"] != wordID || !reflect.DeepEqual(word["Senses"], wantSenses) {
			t.Fatalf("ai-word: code=%d body=%+v, want the English senses of word %s", code, body, wordID)
		}
	}

	ask()
	var cached int64
	if err := sqlitex.DB.Model(&sqlitex.AIEnglishDefinition{}).Where("word_id = ?", wordID).Count(&cached).Error; err != nil || cached != 1 {
		t.Fatalf("ai_english_definitions rows for %s = %d, %v, want 1", wordID, cached, err)
	}

	ask()
	if calls := model.calls.Load(); calls != 1 {
		t.Errorf("model calls = %d, want 1: the repeat answers from the cache", calls)
	}
}
