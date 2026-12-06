package sentence

import (
	"context"
	"encoding/json"
	"strings"

	"enx-api/aitranslate/aiusage"
	"enx-api/aitranslate/en"
	"enx-api/aitranslate/llm"
	"enx-api/aitranslate/spanpair"
	"enx-api/aitranslate/zh"
)

// PairedSystemPrompt is SystemPrompt asking for span pairs in the same reply
// (ADR-103 Decision 5). "sentence" comes first so a truncated reply still
// yields it.
const PairedSystemPrompt = `You are a professional English-to-Chinese translator. Translate the given English sentence into natural, fluent Simplified Chinese, and say which parts of the two sentences correspond.

Return ONLY a JSON object, no prose around it, with "sentence" first:
{"sentence": "<natural fluent Chinese translation of the whole sentence>",
 "pairs": [{"original": "<excerpt of the English sentence>", "translation": "<excerpt of your sentence>"}]}

Rules:
- "sentence": the whole sentence in natural Chinese. No pinyin, no quotes, no explanation.
` + spanpair.Rules + "\n" + zh.SimplifiedRule

// EnglishPairedSystemPrompt is EnglishSystemPrompt asking for span pairs.
const EnglishPairedSystemPrompt = `You help a learner of English. Restate the given English sentence in simpler English, so that the reader understands what it says, and say which parts of the two sentences correspond.

Return ONLY a JSON object, no prose around it, with "sentence" first:
{"sentence": "<one restatement of the whole sentence in simpler English>",
 "pairs": [{"original": "<excerpt of the English sentence>", "translation": "<excerpt of your sentence>"}]}

Rules:
- "sentence": say what the whole sentence says, in simpler English. One restatement, no notes on words, no quotes.
` + spanpair.Rules + "\n" + en.PlainRule

// Paired is a parsed paired reply. Sentence is empty when the reply holds
// none; the caller runs Check on it.
type Paired struct {
	Sentence string
	Pairs    []spanpair.Pair
}

// ParsePaired reads a paired reply. Pairs decode apart from the sentence, and
// a reply that is not valid JSON still gives a recoverable sentence.
func ParsePaired(raw string) Paired {
	start := strings.IndexByte(raw, '{')
	if start < 0 {
		return Paired{Pairs: []spanpair.Pair{}}
	}
	var wire struct {
		Sentence string          `json:"sentence"`
		Pairs    json.RawMessage `json:"pairs"`
	}
	end := strings.LastIndexByte(raw, '}')
	if end <= start || json.Unmarshal([]byte(raw[start:end+1]), &wire) != nil {
		wire.Sentence, wire.Pairs = spanpair.RecoverSentence(raw[start:]), nil
	}
	return Paired{Sentence: strings.TrimSpace(wire.Sentence), Pairs: spanpair.Decode(wire.Pairs)}
}

// CallPaired is Call with span pairs.
func CallPaired(ctx context.Context, chat llm.Chat, text string) (Paired, aiusage.Usage, error) {
	return callPaired(ctx, chat, PairedSystemPrompt, text)
}

// CallEnglishPaired is CallEnglish with span pairs.
func CallEnglishPaired(ctx context.Context, chat llm.Chat, text string) (Paired, aiusage.Usage, error) {
	return callPaired(ctx, chat, EnglishPairedSystemPrompt, text)
}

func callPaired(ctx context.Context, chat llm.Chat, system, text string) (Paired, aiusage.Usage, error) {
	content, u, err := chat(ctx, "translate_sentence", Temperature, system, text)
	if err != nil {
		return Paired{}, u, err
	}
	return ParsePaired(content), u, nil
}
