package wordlist

import (
	"cmp"
	"context"
	"strings"

	"enx-api/dictionary"
)

// EnglishSenses reads how the English dictionary explains a word, without
// looking it up: nil for a word it does not know.
type EnglishSenses interface {
	ReadEnglish(ctx context.Context, english string) (*dictionary.EnglishDefinition, error)
	// StoredEnglishFor reads the stored English AI definitions for one request.
	StoredEnglishFor(userID string) *dictionary.StoredEnglish
}

// Sense is the one English sense a row of the list shows.
type Sense struct {
	POS   string `json:"pos"`
	Gloss string `json:"gloss"`
}

// explainInEnglish turns entries into what an English-explanation user sees
// (ADR-137): no Chinese, the first English sense, and Wiktionary's
// pronunciation, American else British, never ECDICT's. Where Wiktionary has
// no definition, the stored English AI definition's first sense shows, for a
// user who may use AI; its pronunciation stays empty. A word that is unknown
// or cannot be read keeps neither; the first read error is returned.
func explainInEnglish(ctx context.Context, userID string, entries []Entry, senses EnglishSenses) error {
	var failed error
	stored := senses.StoredEnglishFor(userID)
	for i := range entries {
		e := &entries[i]
		e.Chinese, e.Pronunciation = "", ""
		definition, err := senses.ReadEnglish(ctx, e.English)
		failed = cmp.Or(failed, err)
		if err != nil {
			continue
		}
		if definition == nil {
			definition, err = stored.Read(ctx, e.wordID)
			failed = cmp.Or(failed, err)
			if err != nil || definition == nil {
				continue
			}
		}
		// Wiktionary writes /.../ or [...]; words.pronunciation is bare.
		e.Pronunciation = strings.Trim(cmp.Or(definition.PronunciationUS, definition.PronunciationUK), "/[]")
		if len(definition.Senses) > 0 {
			e.Sense = &Sense{POS: definition.Senses[0].POS, Gloss: definition.Senses[0].Gloss}
		}
	}
	return failed
}
