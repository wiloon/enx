package ecdictexchange

import "testing"

func TestLemma(t *testing.T) {
	for exchange, want := range map[string]string{
		"0:see/1:p":                  "see",
		"p:ran/0:run/1:p":            "run",
		"p:superseded/d:superseding": "",
		"":                           "",
	} {
		if got := Lemma(exchange); got != want {
			t.Errorf("Lemma(%q) = %q, want %q", exchange, got, want)
		}
	}
}
