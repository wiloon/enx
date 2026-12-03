package wiktionarycheck

import (
	"context"
	"fmt"
	"io"
	"strings"

	"enx-api/dictionary"
)

// The sense limits of the extension, copied from enx-chrome/src/lib/englishSenses.ts
// (MAX_POPOVER_SENSES, MAX_SENSES_PER_POS, MAX_PANEL_SENSES). Keep them equal.
const (
	maxPopoverSenses = 4
	maxSensesPerPOS  = 2
	maxPanelSenses   = 8
)

// DefaultWords is the word list of the w10n-config runbook.
func DefaultWords() []string {
	return []string{"run", "get", "was", "ran", "left", "selfie", "binge-watch", "serendipity", "kick the bucket", "Tokyo", "don’t"}
}

// Spotcheck is the wiktionary-spotcheck command: it prints the definitions
// the popover and the side panel would show, for the owner to review. It
// returns 0 for a readable file (a word it lacks included) and 2 for usage, a
// file that could not be opened, or a word that could not be read.
func Spotcheck(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	return spotcheck(ctx, args, stdout, stderr, nil)
}

// spotcheck is Spotcheck with wrap, when set, around the reader (tests).
func spotcheck(ctx context.Context, args []string, stdout, stderr io.Writer, wrap func(Reader) Reader) int {
	set := newFlags("wiktionary-spotcheck", stderr)
	file := set.String("file", "", "the built wiktionary-<date>[_rN].db (required)")
	list := set.String("words", "", "comma-separated words in display order (default: the runbook list)")
	if err := set.Parse(args); err != nil {
		return exitOperator
	}
	if *file == "" || set.NArg() > 0 {
		_, _ = fmt.Fprintln(stderr, "wiktionary-spotcheck: -file is required, and takes no other arguments")
		set.Usage()
		return exitOperator
	}
	words := DefaultWords()
	if *list != "" {
		words = strings.Split(*list, ",")
		for i, w := range words {
			words[i] = strings.TrimSpace(w)
			if words[i] == "" {
				_, _ = fmt.Fprintf(stderr, "wiktionary-spotcheck: -words has an empty item in %q\n", *list)
				return exitOperator
			}
		}
	}

	english, closer, err := openEnglish(*file)
	if err != nil {
		_, _ = fmt.Fprintln(stderr, describe(*file, err))
		return exitOperator
	}
	defer func() { _ = closer.Close() }()
	if wrap != nil {
		english = wrap(english)
	}

	code := exitOK
	for _, word := range words {
		_, _ = fmt.Fprintf(stdout, "### %s\n", word)
		def, err := english.ReadEnglish(ctx, word)
		switch {
		case err != nil:
			code = exitOperator
			_, _ = fmt.Fprintf(stdout, "(no definition) — read error: %v\n", err)
			_, _ = fmt.Fprintf(stderr, "%s: %v\n", word, err)
		case def == nil || len(def.Senses) == 0:
			_, _ = fmt.Fprintln(stdout, "(no definition)")
		default:
			printDefinition(stdout, def)
		}
	}
	return code
}

func printDefinition(out io.Writer, def *dictionary.EnglishDefinition) {
	_, _ = fmt.Fprintf(out, "IPA US %q · UK %q", def.PronunciationUS, def.PronunciationUK)
	if def.LemmaNote != "" {
		_, _ = fmt.Fprintf(out, " · note: %s", def.LemmaNote)
	}
	_, _ = fmt.Fprintln(out)

	_, _ = fmt.Fprintln(out, "Popover:")
	taken, perPOS := 0, map[string]int{}
	for _, s := range def.Senses {
		if taken >= maxPopoverSenses {
			break
		}
		if perPOS[s.POS] >= maxSensesPerPOS {
			continue
		}
		taken++
		perPOS[s.POS]++
		_, _ = fmt.Fprintf(out, "  - (%s) %s\n", s.POS, s.Gloss)
	}

	_, _ = fmt.Fprintln(out, "Side panel:")
	for i, s := range def.Senses {
		if i >= maxPanelSenses {
			break
		}
		_, _ = fmt.Fprintf(out, "  %d. (%s) %s", i+1, s.POS, s.Gloss)
		if s.Example != "" {
			_, _ = fmt.Fprintf(out, " — e.g. %s", s.Example)
		}
		_, _ = fmt.Fprintln(out)
	}
}
