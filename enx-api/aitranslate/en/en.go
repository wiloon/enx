// Package en holds what every AI call that explains in plain English shares:
// the reading level its prompt asks for and the check that the reply is not
// Chinese (ADR-139). It is a leaf package, mirroring aitranslate/zh.
package en

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode"
)

// Level is the CEFR level explanations are written at.
const Level = "CEFR B1"

// PlainRule pins the language and the reading level of an English prompt.
const PlainRule = "- Write only in plain English at " + Level + " level: common everyday words and short, clear sentences. " +
	"No rare words, no long clauses. Never write Chinese, except to quote characters that appear in the sentence or the word."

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
// answered in Chinese.
var ErrChineseReply = errors.New("reply is in Chinese")

// IsChinese reports whether reply holds a Han character that appears in none
// of sources, the request's sentence and words: one the reply echoes from the
// page is not a Chinese answer.
func IsChinese(reply string, sources ...string) bool {
	echoed := strings.Join(sources, "")
	for _, r := range reply {
		if isHan(r) && !strings.ContainsRune(echoed, r) {
			return true
		}
	}
	return false
}

// IsChineseRendering checks English-mode sentence and combined contextual
// output. A source excerpt may appear inside English text, but Chinese alone
// or a copy of the mixed source is not an English rendering.
func IsChineseRendering(reply, source string, targets ...string) bool {
	if !strings.ContainsFunc(reply, isHan) {
		return false
	}
	if !strings.ContainsFunc(reply, func(r rune) bool { return unicode.Is(unicode.Latin, r) }) {
		return true
	}
	trim := func(r rune) bool { return unicode.IsSpace(r) || unicode.IsPunct(r) }
	if strings.EqualFold(strings.TrimFunc(reply, trim), strings.TrimFunc(source, trim)) {
		return true
	}
	for _, excerpt := range strings.FieldsFunc(reply, func(r rune) bool { return !isHan(r) }) {
		if !strings.Contains(source, excerpt) && !slices.ContainsFunc(targets, func(target string) bool {
			return strings.Contains(target, excerpt)
		}) {
			return true
		}
	}
	return false
}

func isHan(r rune) bool {
	return unicode.Is(unicode.Han, r)
}
