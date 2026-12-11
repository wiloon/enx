// Package wiktionarycheck is the automated check and the spot-check of the
// built Wiktionary file (ADR-131, #1416). cmd/wiktionary-check and
// cmd/wiktionary-spotcheck only call Check and Spotcheck.
package wiktionarycheck

import (
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"

	"enx-api/dictionary"
	"enx-api/dictionary/adapters"

	_ "github.com/glebarez/go-sqlite"
)

// Exit codes of both commands.
const (
	exitOK       = 0
	exitFailed   = 1 // an expectation failed
	exitOperator = 2 // usage, or a file that could not be opened or read
)

// Reader is how the commands read a word: dictionary.Service.ReadEnglish,
// the path English Word Lookup shares, which creates no word row and never
// falls back to AI.
type Reader interface {
	ReadEnglish(ctx context.Context, english string) (*dictionary.EnglishDefinition, error)
}

// describe names path and the underlying error once.
func describe(path string, err error) string {
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		err = pathErr.Err
	}
	return fmt.Sprintf("%s: %v", path, err)
}

// readOnlyURI is path as an escaped SQLite URI, so that a "?" or "#" in the
// name stays part of it; mode=ro never creates the file.
func readOnlyURI(path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	return (&url.URL{Scheme: "file", Path: abs, RawQuery: "mode=ro"}).String(), nil
}

// openSQL opens path read-only and confirms the connection by querying it.
func openSQL(ctx context.Context, path string) (*sql.DB, error) {
	if _, err := os.Stat(path); err != nil {
		return nil, err
	}
	uri, err := readOnlyURI(path)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", uri)
	if err != nil {
		return nil, err
	}
	var n int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master`).Scan(&n); err != nil {
		return nil, errors.Join(err, db.Close())
	}
	return db, nil
}

// openEnglish opens path through the Wiktionary adapter and the dictionary
// service. The caller closes the result.
func openEnglish(path string) (Reader, io.Closer, error) {
	if _, err := os.Stat(path); err != nil {
		return nil, nil, err
	}
	file, err := adapters.OpenWiktionaryStrict(path)
	if err != nil {
		return nil, nil, err
	}
	return dictionary.NewService(nil, nil, nil, file), file, nil
}

// newFlags makes a flag set that reports on stderr and does not exit.
func newFlags(name string, stderr io.Writer) *flag.FlagSet {
	set := flag.NewFlagSet(name, flag.ContinueOnError)
	set.SetOutput(stderr)
	return set
}
