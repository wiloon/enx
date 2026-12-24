// Command pronunciation-check validates the offline pronunciation index (ADR-166).
package main

import (
	"context"
	"enx-api/wiktionarybuild"
	"flag"
	"fmt"
	"os"
)

func main() {
	file := flag.String("file", "", "pronunciation SQLite file")
	show := flag.Bool("show-evidence", false, "print recording evidence and Commons attribution for the sample")
	flag.Parse()

	if err := wiktionarybuild.CheckPronunciationIndex(context.Background(), *file, os.Stdout, *show); err != nil {
		fmt.Fprintln(os.Stderr, "pronunciation-check:", err)
		os.Exit(1)
	}
}
