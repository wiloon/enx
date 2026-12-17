// Package sense holds what the word-in-context and sentence-with-words
// contracts share about a word's numbered dictionary sense list (ADR-103
// Decision 2): how the prompt writes it and which reply values pick from it.
package sense

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// ContextWhyCases tells the model when a contextual gloss needs a reason
// and how to relate the gloss to a dictionary sense.
const ContextWhyCases = `  - No dictionary definition given, or the meaning is one of its senses or an ordinary sense it already covers: "".
  - Not covered, but it comes from one dictionary sense: say why the word means this here, and name that one source sense and how the meaning comes from it (figurative extension, part-of-speech shift, idiom, narrowing).
  - Not covered and no dictionary sense is related (a proper noun, a new usage, a different word): say only why the word means this here.
`

// Write appends the lemma note and the senses, numbered from 1, each line
// starting with a newline and indent. It writes nothing without senses: the
// note is only context for a list.
func Write(b *strings.Builder, indent, lemmaNote string, senses []string) {
	if len(senses) == 0 {
		return
	}
	if note := oneLine(lemmaNote); note != "" {
		fmt.Fprintf(b, "\n%sLemma note: %s", indent, note)
	}
	fmt.Fprintf(b, "\n%sDictionary senses:", indent)
	for i, s := range senses {
		fmt.Fprintf(b, "\n%s%d. %s", indent, i+1, oneLine(s))
	}
}

// oneLine keeps an entry from breaking out of its numbered line.
func oneLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

// Pick is the 1-based sense a reply chose from a list of count entries, or 0
// when raw is missing or is not a JSON integer from 1 through count.
func Pick(raw json.RawMessage, count int) int {
	n, err := strconv.Atoi(string(raw))
	if err != nil || n < 1 || n > count {
		return 0
	}
	return n
}
