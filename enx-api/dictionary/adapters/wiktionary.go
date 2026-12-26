package adapters

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"

	"enx-api/dictionary"
	"enx-api/platform/logger"

	_ "github.com/glebarez/go-sqlite"
)

// wiktionarySchema is the file format this adapter reads
// (wiktionarybuild writes it).
const wiktionarySchema = "1"

// Wiktionary is the dictionary.Wiktionary backed by the Wiktionary file
// (ADR-131): a third-party file like ECDICT, opened read-only and never
// migrated or edited.
type Wiktionary struct {
	db *sql.DB // nil: unavailable
	// lemmaPreferred and lemmaAlso say the file has those tables; one built
	// before a table marks no key in it.
	lemmaPreferred, lemmaAlso bool
}

// OpenWiktionary opens the file at path. An empty, missing or unreadable one
// is logged and leaves English-English unavailable, as with ECDICT.
func OpenWiktionary(path string) *Wiktionary {
	if path == "" {
		logger.Warnf("WIKTIONARY_DB_PATH not set, English-English lookups will be unavailable")
		return &Wiktionary{}
	}
	file, err := openWiktionaryFile(path)
	if err != nil {
		logger.Warnf("could not open the Wiktionary file %s, English-English lookups will be unavailable: %v", path, err)
		return &Wiktionary{}
	}
	logger.Infof("Wiktionary file opened (read-only): %s", path)
	return file
}

// OpenWiktionaryStrict is OpenWiktionary for a command-line tool: it returns
// the error that OpenWiktionary only logs (a missing file, a schema_version
// this adapter does not read). The caller closes the result.
func OpenWiktionaryStrict(path string) (*Wiktionary, error) {
	return openWiktionaryFile(path)
}

// Close releases the file; it is safe on an unavailable Wiktionary.
func (w *Wiktionary) Close() error {
	if w.db == nil {
		return nil
	}
	return w.db.Close()
}

func openWiktionaryFile(path string) (*Wiktionary, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	// A URI, so that a "?" or "#" in the path stays part of the file name.
	db, err := sql.Open("sqlite", (&url.URL{Scheme: "file", Path: abs, RawQuery: "mode=ro"}).String())
	if err != nil {
		return nil, err
	}
	file := &Wiktionary{db: db}
	var version string
	err = db.QueryRow(`SELECT value FROM meta WHERE key = 'schema_version'`).Scan(&version)
	if err == nil && version != wiktionarySchema {
		err = fmt.Errorf("schema_version %q, want %q", version, wiktionarySchema)
	}
	if err == nil {
		err = db.QueryRow(`SELECT
			EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'lemma_preferred'),
			EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'lemma_also')`).Scan(&file.lemmaPreferred, &file.lemmaAlso)
	}
	if err != nil {
		return nil, errors.Join(err, db.Close())
	}
	return file, nil
}

func (w *Wiktionary) Available() bool { return w.db != nil }

func (w *Wiktionary) Read(ctx context.Context, key string) (dictionary.WiktionaryRecords, error) {
	var records dictionary.WiktionaryRecords
	// Senses come in their entry's rank order, so a new id starts an entry.
	var lastEntry int64
	err := w.each(ctx, `
		SELECT e.id, e.pos, COALESCE(e.ipa_us, ''), COALESCE(e.ipa_uk, ''), s.gloss,
		  COALESCE((SELECT x.text FROM examples x WHERE x.sense_id = s.id ORDER BY x.idx LIMIT 1), '')
		FROM entries e JOIN senses s ON s.entry_id = e.id
		WHERE e.key = ? ORDER BY e.rank, e.id, s.idx`, key, func(rows *sql.Rows) error {
		var id int64
		var entry dictionary.WiktionaryEntry
		var sense dictionary.WiktionarySense
		if err := rows.Scan(&id, &entry.POS, &entry.IPA.US, &entry.IPA.UK, &sense.Gloss, &sense.Example); err != nil {
			return err
		}
		if len(records.Entries) == 0 || id != lastEntry {
			records.Entries = append(records.Entries, entry)
			lastEntry = id
		}
		last := &records.Entries[len(records.Entries)-1]
		last.Senses = append(last.Senses, sense)
		return nil
	})
	if err != nil {
		return dictionary.WiktionaryRecords{}, err
	}
	err = w.each(ctx, `SELECT lemma, lemma_key, tags FROM forms WHERE key = ? ORDER BY rowid`, key, func(rows *sql.Rows) error {
		var form dictionary.WiktionaryForm
		var tags string
		if err := rows.Scan(&form.Lemma, &form.LemmaKey, &tags); err != nil {
			return err
		}
		form.Tags = strings.Fields(tags)
		records.Forms = append(records.Forms, form)
		return nil
	})
	if err != nil {
		return dictionary.WiktionaryRecords{}, err
	}
	err = w.each(ctx, `SELECT COALESCE(ipa_us, ''), COALESCE(ipa_uk, '') FROM form_ipa WHERE key = ? ORDER BY rowid`, key, func(rows *sql.Rows) error {
		var ipa dictionary.IPA
		if err := rows.Scan(&ipa.US, &ipa.UK); err != nil {
			return err
		}
		records.FormIPA = append(records.FormIPA, ipa)
		return nil
	})
	if err != nil {
		return dictionary.WiktionaryRecords{}, err
	}
	if w.lemmaPreferred {
		err = w.each(ctx, `SELECT 1 FROM lemma_preferred WHERE key = ?`, key, func(*sql.Rows) error {
			records.LemmaPreferred = true
			return nil
		})
		if err != nil {
			return dictionary.WiktionaryRecords{}, err
		}
	}
	if w.lemmaAlso {
		err = w.each(ctx, `SELECT lemma_key FROM lemma_also WHERE key = ?`, key, func(rows *sql.Rows) error {
			return rows.Scan(&records.LemmaAlso)
		})
		if err != nil {
			return dictionary.WiktionaryRecords{}, err
		}
	}
	return records, nil
}

// each runs query for key and scans every row.
func (w *Wiktionary) each(ctx context.Context, query, key string, scan func(*sql.Rows) error) error {
	rows, err := w.db.QueryContext(ctx, query, key)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := scan(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}
