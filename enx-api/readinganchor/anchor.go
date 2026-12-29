package readinganchor

import (
	"encoding/json"
	"math"
	"strings"
	"unicode"
)

type Anchor struct {
	Sentence      string           `json:"sentence"`
	Before        *json.RawMessage `json:"before"`
	After         *json.RawMessage `json:"after"`
	Offset        *float64         `json:"offset"`
	ArticleLength *float64         `json:"articleLength"`
	SourceURL     string           `json:"sourceUrl"`
	Title         *string          `json:"title"`
	OccurredAt    *float64         `json:"occurredAt"`
}

// Valid checks the anchor content. Callers validate the source URL with their page key rules.
func (a Anchor) Valid() bool {
	return a.Sentence != "" && len(a.Sentence) <= 1024 &&
		strings.Join(strings.FieldsFunc(a.Sentence, jsWhitespace), " ") == a.Sentence &&
		validContext(a.Before) && validContext(a.After) &&
		isCount(a.Offset) && isCount(a.ArticleLength) && *a.Offset <= *a.ArticleLength &&
		a.Title != nil && a.OccurredAt != nil
}

func jsWhitespace(r rune) bool {
	// Match JavaScript's whitespace set in checkAnchor.
	return unicode.Is(unicode.Zs, r) || r >= '\t' && r <= '\r' ||
		r == '\u2028' || r == '\u2029' || r == '\ufeff'
}

func isCount(n *float64) bool {
	return n != nil && *n >= 0 && math.Trunc(*n) == *n
}

func validContext(raw *json.RawMessage) bool {
	if raw == nil {
		return false
	}
	// The producer slices UTF-16 strings and can leave an unpaired surrogate
	// at a boundary. Validate its unit count but keep the original JSON.
	var s string
	if json.Unmarshal(*raw, &s) != nil {
		return false
	}
	units := 0
	for _, r := range s {
		units++
		if r > '\uffff' {
			units++
		}
	}
	return units <= 32
}
