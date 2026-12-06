package wordcontext

import (
	"context"
	"strings"

	"enx-api/aitranslate/aiusage"
	"enx-api/aitranslate/en"
	"enx-api/aitranslate/llm"
)

// Call is the dictionary-first word gloss on any provider: one prompt
// returns the target word's in-context meaning plus (when a dictionary
// definition was supplied and the meanings diverge) a short explanation
// why, as JSON. ParseResult is lenient about fences and stray prose; a
// missing why is tolerated, a missing word gloss is an error. The usage is
// returned on every path so the caller bills by actual consumption.
func Call(ctx context.Context, chat llm.Chat, sentence, word, definition string) (Result, aiusage.Usage, error) {
	return CallWith(ctx, chat, false, sentence, word, Dictionary{Definition: definition})
}

// CallWith is Call for either explanation language (english: the gloss and its
// why in plain English) and a request that may carry the numbered sense list.
func CallWith(ctx context.Context, chat llm.Chat, english bool, sentence, word string, dict Dictionary) (Result, aiusage.Usage, error) {
	system := SystemPrompt
	if english {
		system = EnglishSystemPrompt
	}
	content, u, err := chat(ctx, "translate_word_in_context", Temperature, system,
		BuildDictionaryContent(sentence, word, dict))
	if err != nil {
		return Result{}, u, err
	}
	res, err := ParseResult(content, dict.Senses...)
	if err != nil {
		return Result{}, u, err
	}
	res.Synonym = usableSynonym(res.Synonym, english, sentence, word)
	return res, u, nil
}

// usableSynonym keeps the synonym only for an English reply, when it is not the
// lookup target and holds no Han character absent from the request. A synonym
// that fails costs only itself.
func usableSynonym(synonym string, english bool, sentence, word string) string {
	if !english || strings.EqualFold(synonym, strings.TrimSpace(word)) || en.IsChinese(synonym, sentence, word) {
		return ""
	}
	return synonym
}
