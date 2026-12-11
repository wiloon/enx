// Package sentenceword holds the contract for the combined "translate the
// whole sentence AND gloss the words it absorbed, as used in that sentence"
// call (ADR-023 Decision 9, which extends ADR-014's one-round-trip idea):
// one LLM call returns the sentence translation plus an in-context gloss for
// every word card the Side Panel's sentence card absorbed.
//
// It is a leaf package: it runs on any llm.Chat and knows no provider.
// Mirrors aitranslate/rephrase.
package sentenceword

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"unicode"

	"enx-api/aitranslate/aiusage"
	"enx-api/aitranslate/en"
	"enx-api/aitranslate/llm"
	"enx-api/aitranslate/sense"
	"enx-api/aitranslate/spanpair"
	"enx-api/aitranslate/zh"

	"golang.org/x/text/cases"
	"golang.org/x/text/language"
)

// Temperature matches plain translation's 0.3 -- one most-natural rendering,
// not creative variety.
const Temperature = 0.3

// senseRule asks for each word's pick from its numbered list (ADR-103
// Decision 2).
const senseRule = `- A word's dictionary definition may instead be its numbered "Dictionary senses". For such a word you may add "sense" to its entry: the number of one of that word's listed senses, as a JSON integer, only when that sense is a direct match for the meaning in "chinese". Omit "sense" for a derived usage (figurative extension, part-of-speech shift, idiom, narrowing) and when no listed sense matches. A "Lemma note" is context, not a numbered sense.
`

// WordsSystemPrompt asks for the sentence translation plus one gloss entry
// per listed word, applying the same "why" rule as wordcontext.SystemPrompt
// (ADR-024) to each.
const WordsSystemPrompt = `You are a professional English-to-Chinese translator. You are given an English sentence and a numbered list of target words or short phrases taken from it, each with an optional dictionary definition.

Return ONLY a JSON object, no prose around it:
{"sentence": "<natural fluent Chinese translation of the whole sentence>",
 "words": [{"word": "<the target word exactly as listed>",
            "chinese": "<its Chinese meaning AS USED IN THIS SENTENCE, not a generic dictionary definition>",
            "why": "<one short Chinese sentence relating that meaning to the dictionary, or an empty string; see the rules>"}]}

Rules:
- "sentence": the whole sentence in natural Chinese. No pinyin, no quotes, no explanation.
- "words": one entry per listed word, in the listed order.
- "chinese": just the contextual meaning, usually a few characters. No pinyin, no quotes, no explanation.
- "why": first decide whether the word's dictionary definition covers the meaning in "chinese", then:
  - No dictionary definition given, or the meaning is one of its senses or an ordinary sense it already covers: "".
  - Not covered, but it comes from one dictionary sense: say why the word means this here, and name that one source sense and how the meaning comes from it (figurative extension, part-of-speech shift, idiom, narrowing).
  - Not covered and no dictionary sense is related (a proper noun, a new usage, a different word): say only why the word means this here.
  - One short sentence, no pinyin, no quotes. Never mention or rule out dictionary senses that don't apply.
` + senseRule + zh.SimplifiedRule

// EnglishWordsSystemPrompt is WordsSystemPrompt in plain English (ADR-139): a
// restatement of the sentence in place of its translation. The "chinese" field
// keeps its name on the wire.
const EnglishWordsSystemPrompt = `You help a learner of English. You are given an English sentence and a numbered list of target words or short phrases taken from it, each with an optional dictionary definition.

Return ONLY a JSON object, no prose around it:
{"sentence": "<one restatement of the whole sentence in simpler English>",
 "words": [{"word": "<the target word exactly as listed>",
            "chinese": "<what it means AS USED IN THIS SENTENCE, in plain English (the field name is fixed; write English), not a generic dictionary definition>",
            "why": "<one short plain-English sentence relating that meaning to the dictionary, or an empty string; see the rules>",
            "synonym": "<optional: a simpler English word or phrase that could replace the target here; see the rules>"}]}

Rules:
- "sentence": say what the whole sentence says, in simpler English. One restatement, no notes on words, no quotes.
- "words": one entry per listed word, in the listed order.
- "chinese": just the contextual meaning, as a short phrase. No quotes, no explanation.
- "why": first decide whether the word's dictionary definition covers the meaning in "chinese", then:
  - No dictionary definition given, or the meaning is one of its senses or an ordinary sense it already covers: "".
  - Not covered, but it comes from one dictionary sense: say why the word means this here, and name that one source sense and how the meaning comes from it (figurative extension, part-of-speech shift, idiom, narrowing).
  - Not covered and no dictionary sense is related (a proper noun, a new usage, a different word): say only why the word means this here.
  - One short sentence, no quotes. Never mention or rule out dictionary senses that don't apply.
` + senseRule + en.SynonymRule + en.PlainRule

// pairsAddendum asks for span pairs in the same reply (ADR-103 Decision 5).
// "sentence" stays first so a truncated reply still yields it.
const pairsAddendum = `

Also say which parts of the two sentences correspond, in a third top-level field of the same JSON object, after "sentence" and "words":
 "pairs": [{"original": "<excerpt of the English sentence>", "translation": "<excerpt of your sentence>"}]

Rules for "pairs":
` + spanpair.Rules

// PairedWordsSystemPrompt and EnglishPairedWordsSystemPrompt are the two
// prompts above with span pairs.
const (
	PairedWordsSystemPrompt        = WordsSystemPrompt + pairsAddendum
	EnglishPairedWordsSystemPrompt = EnglishWordsSystemPrompt + pairsAddendum
)

// WordInput is one word to gloss with its dictionary definition (may be
// empty), in whichever language the user's card shows it.
type WordInput struct {
	Word                 string
	DictionaryDefinition string
	// Senses, when non-empty, replaces DictionaryDefinition as the evidence.
	Senses    []string
	LemmaNote string
}

// WordGloss is one word's contextual meaning. Chinese and Why are both empty
// when the model gave no usable gloss: the caller falls back to an individual
// word-in-context call for that word. Sense is the 1-based entry of that
// word's sense list that directly matches the meaning, 0 for none.
type WordGloss struct {
	Word    string
	Chinese string
	Why     string
	Sense   int
	// Synonym is the simpler English replacement for the word, "" for none. It
	// is set only with a usable gloss; the handler sends it in English only.
	Synonym string
}

// wireGloss keeps sense raw, so a bad value does not cost the entry.
type wireGloss struct {
	Word    string          `json:"word"`
	Chinese string          `json:"chinese"`
	Why     string          `json:"why"`
	Sense   json.RawMessage `json:"sense"`
	Synonym json.RawMessage `json:"synonym"`
}

// WordsResult is the parsed multi-word reply; Words is in request order.
type WordsResult struct {
	SentenceChinese string
	Words           []WordGloss
	// Pairs is the reply's span pairs; empty (never nil) when it has none.
	Pairs []spanpair.Pair
}

// NormalizeWord mirrors enx-chrome's normalizeCardText: trim, collapse
// whitespace runs to one space, lowercase.
func NormalizeWord(s string) string {
	fields := strings.FieldsFunc(s, isCardWhitespace)
	return cases.Lower(language.Und).String(strings.Join(fields, " "))
}

// ECMAScript \s includes WhiteSpace and LineTerminator code points.
func isCardWhitespace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', '\u2028', '\u2029', '\uFEFF':
		return true
	default:
		return unicode.Is(unicode.Zs, r)
	}
}

// DedupeWords drops blank words and later duplicates by NormalizeWord, keeping
// the first occurrence in request order.
func DedupeWords(words []WordInput) []WordInput {
	seen := make(map[string]bool, len(words))
	out := make([]WordInput, 0, len(words))
	for _, w := range words {
		key := NormalizeWord(w.Word)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, w)
	}
	return out
}

// BuildWordsUserContent formats the user message for the multi-word call.
func BuildWordsUserContent(sentence string, words []WordInput) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Sentence: %s\nWords:", sentence)
	for i, w := range words {
		fmt.Fprintf(&b, "\n%d. %s", i+1, w.Word)
		if len(w.Senses) > 0 {
			sense.Write(&b, "   ", w.LemmaNote, w.Senses)
		} else if w.DictionaryDefinition != "" {
			fmt.Fprintf(&b, " | Dictionary definition: %s", w.DictionaryDefinition)
		}
	}
	return b.String()
}

type wireWordsResult struct {
	Sentence string            `json:"sentence"`
	Words    []json.RawMessage `json:"words"`
	Pairs    json.RawMessage   `json:"pairs"`
}

// ParseWordsResult turns a provider's raw reply into a WordsResult for the
// (already deduplicated) request words. The sentence translation is required.
// Entries match request words by NormalizeWord; extra entries are ignored and
// a duplicate entry contributes its first nonblank gloss. A word with no
// usable gloss comes back with empty Chinese and Why, as does every word when
// the reply is not valid JSON but its sentence field is recoverable.
func ParseWordsResult(raw string, words []WordInput) (WordsResult, error) {
	start := strings.IndexByte(raw, '{')
	end := strings.LastIndexByte(raw, '}')
	if start < 0 {
		return WordsResult{}, fmt.Errorf("sentenceword: reply contains no JSON object")
	}

	var wire wireWordsResult
	if end <= start || json.Unmarshal([]byte(raw[start:end+1]), &wire) != nil {
		wire = wireWordsResult{Sentence: spanpair.RecoverSentence(raw[start:])}
	}

	sentence := strings.TrimSpace(wire.Sentence)
	if sentence == "" {
		return WordsResult{}, fmt.Errorf("sentenceword: reply has no sentence translation")
	}
	byKey := make(map[string]wireGloss, len(wire.Words))
	for _, entry := range wire.Words {
		var gloss wireGloss
		if err := json.Unmarshal(entry, &gloss); err != nil {
			continue
		}
		key := NormalizeWord(gloss.Word)
		gloss.Chinese = strings.TrimSpace(gloss.Chinese)
		if key == "" || gloss.Chinese == "" {
			continue
		}
		if _, exists := byKey[key]; !exists {
			byKey[key] = gloss
		}
	}
	out := WordsResult{SentenceChinese: sentence, Words: make([]WordGloss, len(words)), Pairs: spanpair.Decode(wire.Pairs)}
	for i, w := range words {
		entry := byKey[NormalizeWord(w.Word)]
		gloss := WordGloss{Word: w.Word, Chinese: strings.TrimSpace(entry.Chinese)}
		if strings.TrimSpace(w.DictionaryDefinition) != "" || len(w.Senses) > 0 {
			gloss.Why = strings.TrimSpace(entry.Why)
		}
		if gloss.Chinese != "" {
			gloss.Sense = sense.Pick(entry.Sense, len(w.Senses))
			gloss.Synonym = en.Synonym(entry.Synonym, w.Word)
		}
		out.Words[i] = gloss
	}
	return out, nil
}

// CheckEnglish applies the English-mode Chinese check to a parsed result. A
// Chinese restatement rejects the whole reply. Chinese in one word's gloss or
// why blanks both for that word only, so the caller falls back for it.
func CheckEnglish(res WordsResult, sentence string) (WordsResult, error) {
	sources := []string{sentence}
	for _, w := range res.Words {
		sources = append(sources, w.Word)
	}
	if en.IsChinese(res.SentenceChinese, sources...) {
		return WordsResult{}, en.ErrChineseReply
	}
	words := make([]WordGloss, len(res.Words))
	for i, w := range res.Words {
		if en.IsChinese(w.Chinese, sources...) || en.IsChinese(w.Why, sources...) {
			w.Chinese, w.Why, w.Sense, w.Synonym = "", "", 0, ""
		} else if en.IsChinese(w.Synonym, sentence, w.Word) {
			w.Synonym = ""
		}
		words[i] = w
	}
	res.Words = words
	return res, nil
}

// CallWords is the multi-word combined translation on any provider: one
// prompt, one chat call. The usage is returned on every path so the caller
// bills by actual consumption.
func CallWords(ctx context.Context, chat llm.Chat, sentence string, words []WordInput) (WordsResult, aiusage.Usage, error) {
	return callWords(ctx, chat, WordsSystemPrompt, sentence, words)
}

// CallEnglishWords is CallWords with the restatement and glosses in plain
// English.
func CallEnglishWords(ctx context.Context, chat llm.Chat, sentence string, words []WordInput) (WordsResult, aiusage.Usage, error) {
	return callWords(ctx, chat, EnglishWordsSystemPrompt, sentence, words)
}

// CallPairedWords is CallWords with span pairs.
func CallPairedWords(ctx context.Context, chat llm.Chat, sentence string, words []WordInput) (WordsResult, aiusage.Usage, error) {
	return callWords(ctx, chat, PairedWordsSystemPrompt, sentence, words)
}

// CallEnglishPairedWords is CallEnglishWords with span pairs.
func CallEnglishPairedWords(ctx context.Context, chat llm.Chat, sentence string, words []WordInput) (WordsResult, aiusage.Usage, error) {
	return callWords(ctx, chat, EnglishPairedWordsSystemPrompt, sentence, words)
}

func callWords(ctx context.Context, chat llm.Chat, system, sentence string, words []WordInput) (WordsResult, aiusage.Usage, error) {
	content, u, err := chat(ctx, "translate_sentence_with_word", Temperature, system,
		BuildWordsUserContent(sentence, words))
	if err != nil {
		return WordsResult{}, u, err
	}
	res, err := ParseWordsResult(content, words)
	if err != nil {
		return WordsResult{}, u, err
	}
	return res, u, nil
}
