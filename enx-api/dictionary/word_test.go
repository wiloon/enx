package dictionary

import (
	"encoding/json"
	"strings"
	"testing"
)

// Unit tests - no database required

func TestWordSuffix(t *testing.T) {
	word := Word{}
	word.SetEnglish("DHC-")
	if word.English != "DHC" {
		t.Errorf("test failed")
	}
}

func TestWordVe(t *testing.T) {
	word := Word{}
	word.SetEnglish("we've")
	if word.English != "we've" {
		t.Errorf("test failed")
	}
}
func TestPrefixNonEnglishChar(t *testing.T) {
	word := Word{}
	word.SetEnglish("(Assassins")
	if word.Raw != "Assassins" {
		t.Errorf("test failed")
	}
}
func TestTheyd(t *testing.T) {
	word := Word{}
	word.SetEnglish("They'd")
	if word.English != "They'd" {
		t.Errorf("test failed")
	}
}

func TestSetEnglishTrimsSuffixesAndPrefixes(t *testing.T) {
	cases := []struct {
		raw     string
		english string
	}{
		{"morning.", "morning"},
		{"morning,", "morning"},
		{"(bombs)", "bombs"},
		{"DHC--", "DHC"},
		{"don't-", "don't"},
		{"end -", "end"},
	}
	for _, c := range cases {
		word := Word{}
		word.SetEnglish(c.raw)
		if word.English != c.english {
			t.Errorf("SetEnglish(%q).English = %q, want %q", c.raw, word.English, c.english)
		}
	}
}

func TestSetEnglishDropsDigits(t *testing.T) {
	word := Word{}
	word.SetEnglish("ri22ler")
	if word.English != "riler" {
		t.Errorf("SetEnglish(%q).English = %q, want %q", "ri22ler", word.English, "riler")
	}
}

// ADR-043: Raw keeps the page's spelling while English is normalized.
func TestSetEnglishNormalizesLookupSpelling(t *testing.T) {
	for raw, want := range map[string][2]string{
		"don’t":      {"don't", "don’t"},
		"Tom’s":      {"Tom", "Tom’s"},
		"don't":      {"don't", "don't"},
		"well‐known": {"well-known", "well‐known"},
		"well‑known": {"well-known", "well‑known"},
	} {
		w := Word{}
		w.SetEnglish(raw)
		if w.English != want[0] || w.Raw != want[1] {
			t.Errorf("SetEnglish(%q): English=%q Raw=%q, want %q / %q", raw, w.English, w.Raw, want[0], want[1])
		}
	}
}

// ADR-040: Source belongs to a lookup answer; a Word serialized without a
// lookup behind it leaves the field out.
func TestWordWithoutASourceOmitsIt(t *testing.T) {
	b, err := json.Marshal(Word{English: "run"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), `"Source"`) {
		t.Fatalf("got %s, want no Source", b)
	}
}

func TestWordAIFallbackKeepsItsJSONKeys(t *testing.T) {
	b, err := json.Marshal(Word{AIFallback: &AIFallbackOffer{CanUse: true, Auto: false}})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"AIFallback":{"CanUse":true,"Auto":false}`) {
		t.Fatalf("got %s, want AIFallback with CanUse and Auto", b)
	}
	b, err = json.Marshal(Word{})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), `"AIFallback"`) {
		t.Fatalf("got %s, want no AIFallback", b)
	}
}
