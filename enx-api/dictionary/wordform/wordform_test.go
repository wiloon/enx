package wordform

import "testing"

func TestCanonicalStripsPossessiveS(t *testing.T) {
	for word, want := range map[string]string{
		"dog's": "dog",
		"dog’s": "dog",
	} {
		if got := Canonical(word); got != want {
			t.Errorf("Canonical(%q) = %q, want %q", word, got, want)
		}
	}
	if got := Key("dog’s"); got != "dog" {
		t.Errorf("Key(%q) = %q, want dog", "dog’s", got)
	}
}

func TestCanonicalKeepsCaseWhileKeyLowercases(t *testing.T) {
	if got := Canonical("Morning"); got != "Morning" {
		t.Errorf("Canonical(Morning) = %q, want Morning", got)
	}
	if got := Key("Morning"); got != "morning" {
		t.Errorf("Key(Morning) = %q, want morning", got)
	}
}

func TestKeyCanonicalisesBeforeLowerCasing(t *testing.T) {
	for word, want := range map[string]string{
		"Don’t": "don't",
		"Dog's": "dog",
		"DOG'S": "dog's", // Canonical strips only a lowercase 's
		"'s":    "",
	} {
		if got := Key(word); got != want {
			t.Errorf("Key(%q) = %q, want %q", word, got, want)
		}
	}
}

func TestPronunciationKeyPreservesExactForm(t *testing.T) {
	for word, want := range map[string]string{"Dog": "dog", "Dog's": "dog's", "DOG’S": "dog's", "Don’t": "don't", "went": "went", "go": "go", "re-sign": "re-sign", "résumé": "résumé"} {
		if got := PronunciationKey(word); got != want {
			t.Errorf("PronunciationKey(%q) = %q, want %q", word, got, want)
		}
	}
}
