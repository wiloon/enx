package server

import (
	"net/http"
	"strings"
	"testing"

	"enx-api/config"
	"enx-api/wiktionarybuild/wiktionarytest"
)

// ADR-129 Decision 4: anonymous lookup answers in the language the request's
// Accept-Language infers, or the one its body names.

const anonWiktionaryHello = `{"word":"hello","lang_code":"en","pos":"intj","senses":[{"glosses":["A greeting."]}]}`

// anonLanguageEnv serves anonymous lookup with a Wiktionary file that knows
// "hello" and a fake model that counts calls.
func anonLanguageEnv(t *testing.T, edit func(*config.Config)) (base string, model *fakeWordModel) {
	t.Helper()
	model = fakeDeepSeek(t, `{"is_word": true, "quality": 9, "senses": [{"pos": "noun", "gloss": "x"}]}`)
	base = anonEnv(t, func(cfg *config.Config) {
		cfg.SentenceTranslate.Provider = "deepseek"
		cfg.SentenceTranslate.DeepSeek = config.OpenAICompatible{APIKey: "test-key", BaseURL: model.URL}
		cfg.Wiktionary.DBPath = wiktionarytest.Create(t, anonWiktionaryHello)
		if edit != nil {
			edit(cfg)
		}
	})
	return base, model
}

// wantAnonLanguage checks an anonymous answer for "hello": the Wiktionary
// entry for "en", the ECDICT definition for "zh-Hans".
func wantAnonLanguage(t *testing.T, name string, got anonReply, language string) {
	t.Helper()
	if got.status != http.StatusOK || got.body["Status"] != "found" || got.body["ExplanationLanguage"] != language {
		t.Errorf("%s = %d %v, want found in %s", name, got.status, got.body, language)
		return
	}
	chinese, _ := got.body["Chinese"].(string)
	if language == "en" && (got.body["Origin"] != "wiktionary" || chinese != "") ||
		language == "zh-Hans" && (got.body["Origin"] != "ecdict" || !strings.Contains(chinese, "你好")) {
		t.Errorf("%s = %v, want the %s definition", name, got.body, language)
	}
}

func TestE2E_AnonymousLookupLanguageFromAcceptLanguage(t *testing.T) {
	base, _ := anonLanguageEnv(t, nil)
	for _, tc := range []struct{ name, header, want string }{
		{"en-US", "en-US", "en"},
		{"zh-CN", "zh-CN", "zh-Hans"},
		{"ja", "ja", "en"},
	} {
		wantAnonLanguage(t, tc.name, lookupAnon(t, base, anonDeviceA, "hello", "Accept-Language", tc.header), tc.want)
	}
}

func TestE2E_AnonymousLookupWithoutAcceptLanguageAnswersInEnglish(t *testing.T) {
	base, _ := anonLanguageEnv(t, nil)
	// http.DefaultClient adds zh-CN under anonEnv; this client sends no header.
	got := sendAnonWith(t, &http.Client{}, base, "application/json", anonDeviceA, `{"word":"hello"}`)
	wantAnonLanguage(t, "no header", got, "en")
}

func TestE2E_AnonymousLookupBodyLanguageOverridesAcceptLanguage(t *testing.T) {
	base, _ := anonLanguageEnv(t, nil)
	zh := sendAnon(t, base, "application/json", anonDeviceA, `{"word":"hello","explanationLanguage":"zh-Hans"}`, "Accept-Language", "en-US")
	wantAnonLanguage(t, "zh-Hans over en-US", zh, "zh-Hans")
	en := sendAnon(t, base, "application/json", anonDeviceA, `{"word":"hello","explanationLanguage":"en"}`, "Accept-Language", "zh-CN")
	wantAnonLanguage(t, "en over zh-CN", en, "en")
}

func TestE2E_AnonymousLookupRejectsUnsupportedLanguageBeforeCounting(t *testing.T) {
	cfg := noTrialConfig()
	cfg.AnonymousLookup.DeviceDailyLimit = 1
	base, _, token := adminDictEnvWithConfig(t, cfg)

	_, signedIn := doJSONBody(t, http.MethodPost, base+"/api/dictionary/entries/query", token, map[string]any{"words": []string{"hello"}, "explanationLanguage": "fr"})
	got := sendAnon(t, base, "application/json", anonDeviceA, `{"word":"hello","explanationLanguage":"fr"}`)
	if got.status != http.StatusBadRequest || got.body["code"] != "invalid_value" || got.body["message"] != signedIn["message"] || signedIn["message"] == nil {
		t.Fatalf("fr = %d %v, want 400 invalid_value with the signed-in message %v", got.status, got.body, signedIn["message"])
	}
	// The 400 took no device count: the device's one lookup is still there.
	if next := lookupAnon(t, base, anonDeviceA, "hello"); next.status != http.StatusOK {
		t.Fatalf("lookup after the 400 = %d %v, want 200", next.status, next.body)
	}
}

func TestE2E_AnonymousLookupEnglishMissIsNotFoundWithoutAI(t *testing.T) {
	base, model := anonLanguageEnv(t, nil)
	got := lookupAnon(t, base, anonDeviceA, "zzxqv", "Accept-Language", "en-US")
	if _, offered := got.body["AIFallback"]; got.status != http.StatusOK || got.body["Status"] != "not_found" || got.body["ExplanationLanguage"] != "en" || offered {
		t.Fatalf("zzxqv = %d %v, want 200 not_found in en with no AI offer", got.status, got.body)
	}
	if calls := model.calls.Load(); calls != 0 {
		t.Errorf("model calls = %d, want 0", calls)
	}
}

func TestE2E_AnonymousLookupLimitsCountEnglishAsChinese(t *testing.T) {
	t.Run("device", func(t *testing.T) {
		base, _ := anonLanguageEnv(t, func(cfg *config.Config) { cfg.AnonymousLookup.DeviceDailyLimit = 2 })
		for _, language := range []string{"en-US", "zh-CN"} {
			if got := lookupAnon(t, base, anonDeviceA, "hello", "Accept-Language", language); got.status != http.StatusOK {
				t.Fatalf("%s: %d %v", language, got.status, got.body)
			}
		}
		if got := lookupAnon(t, base, anonDeviceA, "hello", "Accept-Language", "en-US"); got.status != http.StatusTooManyRequests || got.body["code"] != "anonymous_lookup_limit_exceeded" {
			t.Fatalf("third = %d %v, want 429 anonymous_lookup_limit_exceeded", got.status, got.body)
		}
	})
	t.Run("ip", func(t *testing.T) {
		base, _ := anonLanguageEnv(t, func(cfg *config.Config) { cfg.AnonymousLookup.IPDailyLimit = 2 })
		for _, language := range []string{"en-US", "zh-CN"} {
			if got := lookupAnon(t, base, anonDeviceA, "hello", "Accept-Language", language); got.status != http.StatusOK {
				t.Fatalf("%s: %d %v", language, got.status, got.body)
			}
		}
		if got := lookupAnon(t, base, anonDeviceB, "hello", "Accept-Language", "en-US"); got.status != http.StatusTooManyRequests || got.body["code"] != "anonymous_lookup_limit_exceeded" {
			t.Fatalf("third = %d %v, want 429 anonymous_lookup_limit_exceeded", got.status, got.body)
		}
	})
}
