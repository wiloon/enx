// Command wiktionary-check asserts what the built Wiktionary file must hold
// (ADR-098, #1416). Run by hand (`task wiktionary:check`) after a build, never
// in CI. Exit 0: all expectations pass; 1: one failed; 2: usage or a file
// that could not be read.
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
	code := wiktionarycheck.Check(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}
