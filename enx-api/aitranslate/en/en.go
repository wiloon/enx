// Package en holds what every AI call that explains in plain English shares:
// the reading level its prompt asks for and the check that the reply is not
// Chinese (ADR-153). It is a leaf package, mirroring aitranslate/zh.
package en

import (
	"encoding/json"
	"errors"
	"strings"
	"unicode"
)

// Level is the CEFR level explanations are written at.
const Level = "CEFR B1"

// PlainRule pins the language and the reading level of an English prompt.
const PlainRule = "- Write only in plain English at " + Level + " level: common everyday words and short, clear sentences. " +
	"No rare words, no long clauses. Use English names or romanization when needed. Do not use Han characters in generated English text."

// SynonymRule asks for the optional simpler synonym (ADR-103 Decision 3).
const SynonymRule = `- "synonym" (optional): one simpler, more common English word that could replace the target word in this sentence. For a phrase, a simpler replacement phrase. A plain JSON string, English only, never the target itself. Omit "synonym" or use "" when no suitable replacement exists (for example for a function word such as "than" or "the").
`

// Synonym decodes a model's raw "synonym" member: the trimmed string, or ""
// when it is missing, not a string, blank, or the target itself ignoring case.
// A bad value never costs the gloss it came with.
func Synonym(raw json.RawMessage, target string) string {
	var s string
	if len(raw) == 0 || json.Unmarshal(raw, &s) != nil {
		return ""
	}
	s = strings.TrimSpace(s)
	if strings.EqualFold(s, strings.TrimSpace(target)) {
		return ""
	}
	return s
}

// ErrChineseReply: an English explanation was asked for and the model
// output contains Han characters.
var ErrChineseReply = errors.New("reply contains Han characters in English mode")

// ContainsHan reports whether generated English text contains a Han character.
func ContainsHan(text string) bool {
	return strings.ContainsFunc(text, func(r rune) bool { return unicode.Is(unicode.Han, r) })
}
