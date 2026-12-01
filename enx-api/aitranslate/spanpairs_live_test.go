package aitranslate_test

import (
	"context"
	"testing"
	"time"

	"enx-api/aitranslate"
	"enx-api/aitranslate/aiusage"
	"enx-api/aitranslate/llm"
	"enx-api/aitranslate/sentence"
	"enx-api/aitranslate/sentenceword"
	"enx-api/aitranslate/spanpair"
	"enx-api/config"
)

var spanPairSamples = []struct {
	sentence string
	words    []sentenceword.WordInput
}{
	{
		sentence: "The tax is a headache for multinational companies that pay him to find a way around it.",
		words:    []sentenceword.WordInput{{Word: "headache"}, {Word: "multinational"}},
	},
	{
		sentence: "The small company weathered the recession better than its rivals, largely because it had refused to borrow during the boom.",
		words:    []sentenceword.WordInput{{Word: "weathered"}, {Word: "boom"}},
	},
	{
		sentence: "The whole plan hinges on whether the council approves the funding before the summer recess.",
		words:    []sentenceword.WordInput{{Word: "hinges"}, {Word: "recess"}},
	},
}

type spanPairRun struct {
	usage   aiusage.Usage
	elapsed time.Duration
	pairs   []spanpair.Pair
}

// TestLiveSpanPairCost compares the current sentence prompts with the paired
// ones (ADR-103 Decision 5) on one provider and model: both endpoints, both
// explanation languages. It asserts only that every call answers; the logged
// token counts and times are for the owner to judge. Opt-in like the
// word-in-context live test above it in this package.
func TestLiveSpanPairCost(t *testing.T) {
	cfg, err := config.Load("")
	if err != nil {
		t.Fatalf("config.Load: %v", err)
	}
	if cfg.SentenceTranslate.OpenRouter.APIKey == "" {
		t.Skip("no OpenRouter API key configured (OPENROUTER_API_KEY); live comparison skipped")
	}
	cfg.SentenceTranslate.Provider = "openrouter"
	provider, err := aitranslate.New(context.Background(), cfg.SentenceTranslate)
	if err != nil {
		t.Fatalf("aitranslate.New: %v", err)
	}
	t.Logf("provider=openrouter model=%q (empty: provider default)", cfg.SentenceTranslate.OpenRouter.Model)

	plain := func(call func(context.Context, llm.Chat, string) (string, aiusage.Usage, error)) func(context.Context, string, []sentenceword.WordInput) (spanPairRun, error) {
		return func(ctx context.Context, s string, _ []sentenceword.WordInput) (spanPairRun, error) {
			_, usage, err := call(ctx, provider.Chat, s)
			return spanPairRun{usage: usage}, err
		}
	}
	paired := func(call func(context.Context, llm.Chat, string) (sentence.Paired, aiusage.Usage, error)) func(context.Context, string, []sentenceword.WordInput) (spanPairRun, error) {
		return func(ctx context.Context, s string, _ []sentenceword.WordInput) (spanPairRun, error) {
			res, usage, err := call(ctx, provider.Chat, s)
			return spanPairRun{usage: usage, pairs: res.Pairs}, err
		}
	}
	words := func(call func(context.Context, llm.Chat, string, []sentenceword.WordInput) (sentenceword.WordsResult, aiusage.Usage, error)) func(context.Context, string, []sentenceword.WordInput) (spanPairRun, error) {
		return func(ctx context.Context, s string, w []sentenceword.WordInput) (spanPairRun, error) {
			res, usage, err := call(ctx, provider.Chat, s, w)
			return spanPairRun{usage: usage, pairs: res.Pairs}, err
		}
	}

	for _, mode := range []struct {
		name           string
		current, paird func(context.Context, string, []sentenceword.WordInput) (spanPairRun, error)
	}{
		{"sentence/zh-Hans", plain(sentence.Call), paired(sentence.CallPaired)},
		{"sentence/en", plain(sentence.CallEnglish), paired(sentence.CallEnglishPaired)},
		{"sentence-with-words/zh-Hans", words(sentenceword.CallWords), words(sentenceword.CallPairedWords)},
		{"sentence-with-words/en", words(sentenceword.CallEnglishWords), words(sentenceword.CallEnglishPairedWords)},
	} {
		t.Run(mode.name, func(t *testing.T) {
			var current, with spanPairRun
			run := func(total *spanPairRun, call func(context.Context, string, []sentenceword.WordInput) (spanPairRun, error), s string, w []sentenceword.WordInput) {
				ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
				defer cancel()
				start := time.Now()
				got, err := call(ctx, s, w)
				if err != nil {
					t.Fatalf("%q: %v", s, err)
				}
				total.elapsed += time.Since(start)
				total.usage.PromptTokens += got.usage.PromptTokens
				total.usage.CompletionTokens += got.usage.CompletionTokens
				total.pairs = append(total.pairs, got.pairs...)
			}
			for _, s := range spanPairSamples {
				run(&current, mode.current, s.sentence, s.words)
				run(&with, mode.paird, s.sentence, s.words)
			}
			t.Logf("current: prompt=%d completion=%d elapsed=%s", current.usage.PromptTokens, current.usage.CompletionTokens, current.elapsed.Round(time.Millisecond))
			t.Logf("paired:  prompt=%d completion=%d elapsed=%s pairs=%d", with.usage.PromptTokens, with.usage.CompletionTokens, with.elapsed.Round(time.Millisecond), len(with.pairs))
			t.Logf("difference: prompt=%+d completion=%+d elapsed=%s",
				with.usage.PromptTokens-current.usage.PromptTokens,
				with.usage.CompletionTokens-current.usage.CompletionTokens,
				(with.elapsed - current.elapsed).Round(time.Millisecond))
		})
	}
}
