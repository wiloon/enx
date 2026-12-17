// Package spanpair holds what the two sentence calls share when they also ask
// for span pairs (ADR-103 Decision 5): which excerpt of the sentence each
// excerpt of its translation or restatement says. It is a leaf package.
package spanpair

import (
	"encoding/json"
	"slices"
	"strings"

	"enx-api/aitranslate/en"
)

// Pair is one excerpt of the original sentence and the excerpt of the
// translation or restatement that says it.
type Pair struct {
	Original    string `json:"original"`
	Translation string `json:"translation"`
}

// DropHanTranslations removes unusable English alignment pairs. Original
// excerpts are copied from the source and may contain Han characters.
func DropHanTranslations(pairs []Pair) []Pair {
	return slices.DeleteFunc(pairs, func(pair Pair) bool {
		return en.ContainsHan(pair.Translation)
	})
}

// Rules is the part of a paired prompt that explains the "pairs" field.
const Rules = `- "pairs": which parts of your "sentence" say which parts of the original source.
  - "original": an excerpt copied character for character from the original source.
  - "translation": the excerpt copied character for character from your "sentence" that says the same thing.
  - Pair phrases, not single words: the two sides may differ in length.
  - Leave out text with no counterpart. Pairs must not overlap. Copy enough that each excerpt occurs only once in its sentence.`

// Decode reads a reply's "pairs" value. Pairs are optional extras beside the
// sentence, so anything but an array of objects with both string fields reads
// as no pairs at all. The result is never nil: it serialises as [].
func Decode(raw json.RawMessage) []Pair {
	var wire []*struct {
		Original    *string `json:"original"`
		Translation *string `json:"translation"`
	}
	if json.Unmarshal(raw, &wire) != nil {
		return []Pair{}
	}
	pairs := make([]Pair, 0, len(wire))
	for _, p := range wire {
		if p == nil || p.Original == nil || p.Translation == nil {
			return []Pair{}
		}
		pairs = append(pairs, Pair{Original: *p.Original, Translation: *p.Translation})
	}
	return pairs
}

// RecoverSentence reads the top-level "sentence" of a JSON object that does
// not parse as a whole, such as a truncated reply. It reads complete top-level
// fields in order, stopping at the first syntax error; decoding each value as
// a unit keeps nested sentence fields out of recovery. It returns "" when
// there is none to recover.
func RecoverSentence(raw string) string {
	dec := json.NewDecoder(strings.NewReader(raw))
	if _, err := dec.Token(); err != nil {
		return ""
	}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return ""
		}
		var value json.RawMessage
		if err := dec.Decode(&value); err != nil {
			return ""
		}
		if key == "sentence" {
			var sentence string
			if json.Unmarshal(value, &sentence) == nil {
				return strings.TrimSpace(sentence)
			}
		}
	}
	return ""
}
