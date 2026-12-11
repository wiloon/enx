// Command wiktionary-spotcheck prints the definitions of a list of words as
// the popover and the side panel show them, for the owner's quality review of
// a built Wiktionary file (ADR-131, #1416). Exit 0: the file was readable; 2:
// usage, or a file or word that could not be read.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"enx-api/wiktionarycheck"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := wiktionarycheck.Spotcheck(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}
