// Package wordform turns a token from a page into the form a word is looked
// up under. It sits apart from package dictionary so that wiktionarybuild,
// which package dictionary does not depend on, can use it too.
package wordform

import (
	"regexp"
	"strings"
)

// nonEnglish matches everything Clean strips from a token. Compiled once:
// it runs for every token of every page.
var nonEnglish = regexp.MustCompile(`[^a-zA-Z\-‐‑'’ ]+`)

var compoundHyphens = strings.NewReplacer("‐", "-", "‑", "-")

// Clean drops everything but letters, hyphens, apostrophes and spaces
// ("morning." -> "morning"). It keeps the page's spelling otherwise.
func Clean(raw string) string {
	return nonEnglish.ReplaceAllString(raw, "")
}

// Normalize folds compound hyphens, cleans and trims the word, and applies
// Canonical. Case is kept.
func Normalize(raw string) string {
	raw = Clean(compoundHyphens.Replace(raw))
	// Keep dictionary prefix entries distinct from standalone words.
	// Keep this list in sync with enx-chrome/src/lib/dictionaryPrefixes.ts.
	switch strings.ToLower(raw) {
	case "pre-", "post-", "non-", "anti-":
		return raw
	}

	english := raw
	if !strings.Contains(raw, "'s") &&
		!strings.Contains(raw, "’s") &&
		!strings.Contains(raw, "'t") &&
		!strings.Contains(raw, "'ve") &&
		!strings.Contains(raw, "'m") &&
		!strings.Contains(raw, "'d") &&
		!strings.Contains(raw, "'re") {
		english = strings.TrimSuffix(english, "-")
		english = strings.TrimSuffix(english, "’")
		english = strings.TrimSuffix(english, ".")
		english = strings.TrimSuffix(english, ",")
		english = strings.TrimPrefix(english, "(")
		english = strings.TrimSuffix(english, ")")
		english = Clean(english)
	}

	if strings.HasSuffix(english, "-") || strings.HasSuffix(english, " ") {
		english = english[:len(english)-1]
	}
	return Canonical(english)
}

// Key is the key a word is stored and looked up under in the Wiktionary file.
func Key(word string) string { return strings.ToLower(Canonical(word)) }

// Canonical straightens curly apostrophes ("don’t" -> "don't", ADR-043) and
// drops a possessive "'s" ("dog's" -> "dog").
func Canonical(english string) string {
	english = strings.ReplaceAll(english, "’", "'")
	return strings.ReplaceAll(english, "'s", "")
}

// PronunciationKey identifies the spelling actually spoken in a recording.
func PronunciationKey(word string) string {
	return strings.ToLower(strings.ReplaceAll(word, "’", "'"))
}
