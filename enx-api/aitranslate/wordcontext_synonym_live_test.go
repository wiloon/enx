package aitranslate_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"enx-api/aitranslate"
	"enx-api/aitranslate/wordcontext"
	"enx-api/config"
)

// TestLiveWordContextEnglishSynonym sends two samples through the production
// English word-in-context call on OpenRouter (ADR-103 Decision 3): a word with
// a plausible simpler replacement, and a function word with none. Opt-in like
// TestLiveWordContextWhyRelatesMeaningToDictionary: it skips when no OpenRouter
// API key is configured. Deterministic acceptance lives in the fake-chat tests.
func TestLiveWordContextEnglishSynonym(t *testing.T) {
	cfg, err := config.Load("")
	if err != nil {
		t.Fatalf("config.Load: %v", err)
	}
	if cfg.SentenceTranslate.OpenRouter.APIKey == "" {
		t.Skip("no OpenRouter API key configured (OPENROUTER_API_KEY); live synonym test skipped")
	}
	cfg.SentenceTranslate.Provider = "openrouter"
	provider, err := aitranslate.New(context.Background(), cfg.SentenceTranslate)
	if err != nil {
		t.Fatalf("aitranslate.New: %v", err)
	}

	for _, s := range []struct {
		name, sentence, word string
		wantSynonym          bool
	}{
		{"multinational", "He works for multinational companies that pay him.", "multinational", true},
		{"than", "She is taller than her brother.", "than", false},
	} {
		t.Run(s.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
			defer cancel()
			got, _, err := wordcontext.CallWith(ctx, provider.Chat, true, s.sentence, s.word, wordcontext.Dictionary{})
			if err != nil {
				t.Fatalf("wordcontext.CallWith: %v", err)
			}
			t.Logf("word: %s\n-> gloss: %s\n-> synonym: %q", s.word, got.WordChinese, got.Synonym)
			if s.wantSynonym && (got.Synonym == "" || strings.EqualFold(got.Synonym, s.word)) {
				t.Errorf("synonym = %q, want a replacement for %q", got.Synonym, s.word)
			}
			if !s.wantSynonym && got.Synonym != "" {
				t.Errorf("synonym = %q, want none for %q", got.Synonym, s.word)
			}
		})
	}
}
