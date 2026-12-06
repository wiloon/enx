package aitranslate_test

import (
	"testing"

	"enx-api/aitranslate/sentenceword"
)

// An English-mode gloss blanked for being Chinese cannot keep its sense mark.
func TestCheckEnglishDropsSenseWithTheGloss(t *testing.T) {
	res, err := sentenceword.CheckEnglish(sentenceword.WordsResult{
		SentenceChinese: "Taller than I am.",
		Words:           []sentenceword.WordGloss{{Word: "than", Chinese: "与某人相比较", Sense: 1}},
	}, "Taller than me.")
	if err != nil {
		t.Fatal(err)
	}
	if got := res.Words[0]; got.Chinese != "" || got.Sense != 0 {
		t.Fatalf("got %+v, want a blank gloss with no sense", got)
	}
}
