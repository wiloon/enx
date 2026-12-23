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
	flag.StringVar(&opts.Input, "input", "", "raw-wiktextract-data.jsonl.gz from kaikki.org (required)")
	flag.StringVar(&opts.ECDICT, "ecdict", "", "ECDICT stardict.db, read for POS ranking and lemma selection (required for dictionary mode)")
	flag.StringVar(&opts.Out, "out", "", "SQLite file (or pronunciation JSONL) to create; must not exist (required)")
	flag.StringVar(&opts.SourceDate, "source-date", "", "kaikki extraction date, YYYY-MM-DD (required)")
	pronunciationOnly := flag.Bool("pronunciation-only", false, "extract recording candidates as JSONL without ECDICT (ADR-166)")
	flag.Parse()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	run := wiktionarybuild.Run
	if *pronunciationOnly {
		run = wiktionarybuild.RunPronunciation
	}
	if err := run(ctx, opts); err != nil {
		fmt.Fprintln(os.Stderr, "wiktionary-build:", err)
		stop()
		os.Exit(1)
	}
}
