// Package sentence renders a reading selection in Simplified Chinese or
// plain English (ADR-139, ADR-152).
package sentence

import (
	"context"
	"errors"
	"strings"

	"enx-api/aitranslate/aiusage"
	"enx-api/aitranslate/en"
	"enx-api/aitranslate/llm"
	"enx-api/aitranslate/zh"
)

// SourceRule describes the selections accepted by both sentence endpoints.
const SourceRule = "The source can be English, Chinese, or a mix of both, including Chinese without spaces or terminal punctuation. "

// Rendering rules are shared by the plain, paired and combined prompts.
const (
	ChineseRenderingRule = "Translate the entire source faithfully into natural, fluent Simplified Chinese."
	EnglishRenderingRule = "Render the entire source faithfully in simpler English. Translate any Chinese and simplify any English. Preserve source names or quote source excerpts when needed."
)

// SystemPrompt asks for the translation and nothing else, so the reply can be
// shown as-is.
const SystemPrompt = SourceRule + ChineseRenderingRule + `

Rules:
- Reply with the Chinese translation only, no explanation, no pinyin, no wrapping quotes.
` + zh.SimplifiedRule

// EnglishSystemPrompt asks for one plain English rendering.
const EnglishSystemPrompt = SourceRule + EnglishRenderingRule + `

Rules:
- Reply with one restatement only: no notes on words, no explanation of hard words, no wrapping quotes.
` + en.PlainRule

// Temperature: one most-natural rendering, not creative variety.
const Temperature = 0.3

// Call translates text on any provider. The reply is returned as the model
// wrote it; the caller runs Check on it.
func Call(ctx context.Context, chat llm.Chat, text string) (string, aiusage.Usage, error) {
	return chat(ctx, "translate_sentence", Temperature, SystemPrompt, text)
}

// CallEnglish renders the source in simpler English; otherwise like Call.
func CallEnglish(ctx context.Context, chat llm.Chat, text string) (string, aiusage.Usage, error) {
	return chat(ctx, "translate_sentence", Temperature, EnglishSystemPrompt, text)
}

// CheckEnglish rejects a restatement of source that is in Chinese.
func CheckEnglish(raw, source string) error {
	if en.IsChineseRendering(raw, source) {
		return en.ErrChineseReply
	}
	return nil
}

// ErrEmptyTranslation: the model replied, but with nothing to show.
var ErrEmptyTranslation = errors.New("empty translation")

// Check rejects a reply that is unusable as a translation: one that is empty or
// only whitespace.
func Check(raw string) error {
	if strings.TrimSpace(raw) == "" {
		return ErrEmptyTranslation
	}
	return nil
}
