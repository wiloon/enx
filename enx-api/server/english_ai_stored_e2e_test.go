package server

import (
	"net/http"
	"reflect"
	"testing"

	"enx-api/utils/sqlitex"
	"enx-api/wiktionarybuild/wiktionarytest"
)

// ADR-135: reading a stored English AI definition depends on AI access, not on
// a define-word provider. With no provider configured an entitled user still
// gets it from the Word List and from English Word Lookup, and a word with no
// row stays a miss: nothing is generated.
func TestE2E_StoredEnglishAIDefinitionIsReadWithoutAProvider(t *testing.T) {
	cfg := noTrialConfig()
	cfg.SentenceTranslate.Provider = ""
	cfg.Wiktionary.DBPath = wiktionarytest.Create(t,
		`{"word":"hello","lang_code":"en","pos":"intj","senses":[{"glosses":["A greeting."]}]}`,
	)
	base, _, token := adminDictEnvWithConfig(t, cfg)
	const wordID = "e2e-stored-english-ai-rizzler"
	t.Cleanup(func() {
		sqlitex.DB.Exec("DELETE FROM ai_english_definitions WHERE word_id = ?", wordID)
		sqlitex.DB.Exec("DELETE FROM user_dicts WHERE word_id = ?", wordID)
		sqlitex.DB.Exec("DELETE FROM words WHERE id = ?", wordID)
		sqlitex.DB.Exec("DELETE FROM credit_accounts")
	})
	setExplanationLanguage(t, base, token, "en")
	var userID string
	if err := sqlitex.DB.Raw("SELECT id FROM users WHERE auth_subject = ?", nonAdminSub).Scan(&userID).Error; err != nil || userID == "" {
		t.Fatalf("user id = %q, %v", userID, err)
	}
	for _, row := range []any{
		&sqlitex.CreditAccount{UserId: userID, TopupBalance: 25, UpdatedAt: 1},
		&sqlitex.Word{Id: wordID, English: "rizzler", CreatedAt: 1, UpdatedAt: 1},
		&sqlitex.UserDict{UserId: userID, WordId: wordID, QueryCount: 1, CreatedAt: 1, UpdatedAt: 1},
		&sqlitex.AIEnglishDefinition{WordID: wordID, Senses: `[{"pos":"noun","gloss":"A person with charm."}]`, Quality: 9, PromptVersion: "test", CreatedAt: 1, UpdatedAt: 1},
	} {
		if err := sqlitex.DB.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}

	t.Run("word list", func(t *testing.T) {
		code, body := doJSONBody(t, http.MethodGet, base+"/api/me/words", token, nil)
		words, _ := body["words"].([]any)
		if code != http.StatusOK || len(words) != 1 {
			t.Fatalf("code=%d body=%v, want one word", code, body)
		}
		wantSense := map[string]any{"pos": "noun", "gloss": "A person with charm."}
		if sense := words[0].(map[string]any)["sense"]; !reflect.DeepEqual(sense, wantSense) {
			t.Errorf("sense = %v, want %v", sense, wantSense)
		}
	})

	t.Run("word lookup", func(t *testing.T) {
		results := entriesRaw(t, base, token, `{"words":["rizzler","zzxqv"]}`)

		wantSenses := []any{map[string]any{"pos": "noun", "gloss": "A person with charm."}}
		if got := results[0]; got["Status"] != "found" || got["Origin"] != "ai" || !reflect.DeepEqual(got["Senses"], wantSenses) {
			t.Errorf("rizzler = %v, want the stored AI definition", got)
		}
		wantOffer := map[string]any{"Auto": false, "CanUse": false}
		if miss := results[1]; miss["Status"] != "not_found" || !reflect.DeepEqual(miss["AIFallback"], wantOffer) {
			t.Errorf("zzxqv = %v, want the plain miss: no AI is wired", miss)
		}
	})
}
