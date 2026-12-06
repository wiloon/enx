package dictionary

import (
	"strings"

	"enx-api/dictionary/wordform"
)

// Word is the answer shape of the word endpoints: the looked-up word plus the
// per-user review state.
type Word struct {
	// id in DB (UUID)
	Id string
	// raw paragraph item, e.g. `morning.`
	Raw string
	// english word, e.g. `morning`
	English       string
	Chinese       string
	Pronunciation string
	// key is lower case of english word, e.g. `morning`
	Key string

	// 0: false, 1: true
	Known     bool
	LoadCount int
	// 0: default: normal type
	// 1: raw: this word would not be translated
	WordType int

	// Where the definition first came from, "ecdict" or "ai" (ADR-045). Left
	// out when empty so the many places that serialize a Word without a
	// lookup behind it don't grow a field.
	Origin string `json:"Origin,omitempty"`

	// Which source answered this lookup: "local" (the words table),
	// "ecdict", "miss", "timeout" or "error" (ADR-040). Set only on a lookup
	// answer; not the same thing as Origin.
	Source string `json:"Source,omitempty"`

	// What the AI fallback offers after a lookup found nothing (ADR-045).
	// Present only on such a miss, and only when the fallback is set up.
	AIFallback *AIFallbackOffer `json:"AIFallback,omitempty"`
}

// SetEnglish fills Raw, English and Key from a word as it appeared on a page.
func (word *Word) SetEnglish(raw string) {
	word.Raw = wordform.Clean(raw)
	english := wordform.Normalize(raw)
	word.English = english
	word.Key = strings.ToLower(english)
}
