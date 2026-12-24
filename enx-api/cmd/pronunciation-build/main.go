// Command pronunciation-build creates the offline pronunciation index (ADR-166).
package main

import (
	"context"
	"enx-api/wiktionarybuild"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	var opts wiktionarybuild.IndexOptions
	flag.StringVar(&opts.Candidates, "candidates", "", "pronunciation candidate JSONL")
	flag.StringVar(&opts.Snapshot, "snapshot", "", "Commons snapshot JSONL")
	flag.StringVar(&opts.Out, "out", "", "new pronunciation SQLite file")
	flag.Parse()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := wiktionarybuild.RunPronunciationIndex(ctx, opts); err != nil {
		fmt.Fprintln(os.Stderr, "pronunciation-build:", err)
		os.Exit(1)
	}
}
