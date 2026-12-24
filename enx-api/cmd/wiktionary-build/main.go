// Command wiktionary-build turns kaikki.org's Wiktextract data into the
// read-only SQLite file English-English lookups read (ADR-131, #1233). It is
// run by hand (`task wiktionary:build`), never in CI, and is not part of the
// server image.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"enx-api/wiktionarybuild"
)

func main() {
	opts := wiktionarybuild.Options{Log: os.Stdout}
	flag.StringVar(&opts.Input, "input", "", "raw Wiktextract gzip or candidate JSONL for snapshot mode (required)")
	flag.StringVar(&opts.ECDICT, "ecdict", "", "ECDICT stardict.db, read for POS ranking and lemma selection (required for dictionary mode)")
	flag.StringVar(&opts.Out, "out", "", "SQLite file (or pronunciation JSONL) to create; must not exist (required)")
	flag.StringVar(&opts.SourceDate, "source-date", "", "kaikki extraction date, YYYY-MM-DD (required outside snapshot mode)")
	pronunciationOnly := flag.Bool("pronunciation-only", false, "extract recording candidates as JSONL without ECDICT (ADR-166)")
	snapshot := flag.Bool("pronunciation-snapshot", false, "prepare a licensed Commons metadata snapshot from candidate JSONL (ADR-166)")
	flag.Parse()
	if *pronunciationOnly && *snapshot {
		fmt.Fprintln(os.Stderr, "wiktionary-build: choose one pronunciation mode")
		os.Exit(2)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	run := wiktionarybuild.Run
	switch {
	case *pronunciationOnly:
		run = wiktionarybuild.RunPronunciation
	case *snapshot:
		run = func(ctx context.Context, opts wiktionarybuild.Options) error {
			return wiktionarybuild.RunPronunciationSnapshot(ctx, opts, nil)
		}
	}
	if err := run(ctx, opts); err != nil {
		fmt.Fprintln(os.Stderr, "wiktionary-build:", err)
		stop()
		os.Exit(1)
	}
}
