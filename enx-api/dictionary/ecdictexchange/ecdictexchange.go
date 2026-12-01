// Package ecdictexchange reads ECDICT's exchange field. No I/O: lookup and
// the Wiktionary build share it.
package ecdictexchange

import "strings"

// Lemma is the lemma ECDICT names for a word ("0:see/1:p" -> "see"), empty
// when it names none. The "1:" codes beside it are not read: some are wrong.
func Lemma(exchange string) string {
	for _, part := range strings.Split(exchange, "/") {
		if lemma, ok := strings.CutPrefix(part, "0:"); ok {
			return lemma
		}
	}
	return ""
}
