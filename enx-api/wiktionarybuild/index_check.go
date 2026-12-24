package wiktionarybuild

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"enx-api/dictionary/wordform"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

var coverageForms = []string{"lead", "read", "went", "go", "dog’s", "dog", "running", "runs", "colour", "color"}

const exactRecordingLookup = `
SELECT e.page_id, r.commons, e.candidate
FROM evidence e INDEXED BY pronunciation_lookup JOIN recordings r USING (page_id)
WHERE e.key = ? ORDER BY e.page_id, e.candidate
`

// CheckPronunciationIndex validates a read-only artifact and reports fixed-sample coverage.
func CheckPronunciationIndex(ctx context.Context, path string, out io.Writer, showEvidence bool) error {
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	dsn, err := sqliteURI(path, "mode=ro&immutable=1")
	if err != nil {
		return err
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	if err := checkIndexSchema(ctx, db); err != nil {
		return err
	}
	for _, key := range []string{"schema_version", "builder_version", "source_date", "input_sha256", "candidate_sha256", "snapshot_sha256", "outcomes_sha256"} {
		var value string
		if err := db.QueryRowContext(ctx, "SELECT value FROM meta WHERE key=?", key).Scan(&value); err != nil {
			return fmt.Errorf("incompatible metadata %s: %w", key, err)
		}
		if !validIndexFact(key, value) {
			return fmt.Errorf("incompatible metadata %s: %q", key, value)
		}
	}
	pages, err := checkStoredRecordings(ctx, db)
	if err != nil {
		return err
	}
	if err := checkStoredEvidence(ctx, db, pages); err != nil {
		return err
	}

	hits, sample := 0, 0
	for _, form := range coverageForms {
		count, err := checkExactForm(ctx, db, out, form, showEvidence)
		if err != nil {
			return err
		}
		if count == 0 {
			_, _ = fmt.Fprintf(out, "%s: unavailable\n", form)
			continue
		}
		_, _ = fmt.Fprintf(out, "%s: %d\n", form, count)
		hits++
		sample += count
	}
	_, err = fmt.Fprintf(out, "coverage: %d/%d\nsample recordings: %d\neligible recordings: %d\nartifact bytes: %d\n", hits, len(coverageForms), sample, len(pages), info.Size())
	return err
}

func checkStoredRecordings(ctx context.Context, db *sql.DB) (map[int64]bool, error) {
	rows, err := db.QueryContext(ctx, "SELECT page_id, commons FROM recordings")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	pages := make(map[int64]bool)
	for rows.Next() {
		var id int64
		var data string
		var row snapshotOutcome
		if err := rows.Scan(&id, &data); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(data), &row); err != nil || row.PageID != id || row.Status != "available" || !validOutcome(row) {
			return nil, fmt.Errorf("invalid stored Commons recording %d", id)
		}
		pages[id] = false
	}
	return pages, rows.Err()
}

func checkStoredEvidence(ctx context.Context, db *sql.DB, pages map[int64]bool) error {
	rows, err := db.QueryContext(ctx, "SELECT key, page_id, candidate FROM evidence")
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	filePages := make(map[string]int64)
	for rows.Next() {
		var key, data string
		var page int64
		if err := rows.Scan(&key, &page, &data); err != nil {
			return err
		}
		if _, exists := pages[page]; !exists {
			return fmt.Errorf("evidence for %q references missing Commons recording %d", key, page)
		}
		var row recordingCandidate
		decoder := json.NewDecoder(strings.NewReader(data))
		decoder.UseNumber()
		if !json.Valid([]byte(data)) || decoder.Decode(&row) != nil ||
			row.Key != key || !validIndexKey(key) || !validCandidateEvidence(row) {
			return fmt.Errorf("invalid stored evidence for %q on Commons page %d", key, page)
		}
		if prior, exists := filePages[row.File]; exists && prior != page {
			return fmt.Errorf("evidence file %q refers to multiple Commons pages", row.File)
		}
		filePages[row.File], pages[page] = page, true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for page, hasEvidence := range pages {
		if !hasEvidence {
			return fmt.Errorf("Commons recording %d has no evidence", page)
		}
	}
	var conflict bool
	if err := db.QueryRowContext(ctx, "SELECT EXISTS("+conflictingRecordingEvidence+")").Scan(&conflict); err != nil {
		return err
	}
	if conflict {
		return fmt.Errorf("conflicting stored evidence for an exact form and Commons page")
	}
	return nil
}

func checkIndexSchema(ctx context.Context, db *sql.DB) error {
	// The artifact is emitted by the versioned builder, so check its DDL
	// against the same definitions, including constraints and index order.
	for _, object := range []struct{ name, ddl string }{
		{"meta", indexMetaDDL}, {"recordings", indexRecordingsDDL},
		{"evidence", indexEvidenceDDL}, {"pronunciation_lookup", indexLookupDDL},
	} {
		var matches bool
		err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name=? AND sql=?)", object.name, object.ddl).Scan(&matches)
		if err != nil {
			return fmt.Errorf("incompatible schema %s: %w", object.name, err)
		}
		if !matches {
			return fmt.Errorf("incompatible schema %s", object.name)
		}
	}
	return nil
}

func validIndexFact(key, value string) bool {
	switch key {
	case "schema_version":
		return value == indexSchemaVersion
	case "builder_version":
		return value == indexBuilderVersion
	case "source_date":
		_, err := time.Parse(time.DateOnly, value)
		return err == nil
	}
	digest, err := hex.DecodeString(value)
	return err == nil && len(digest) == sha256.Size
}

func checkExactForm(ctx context.Context, db *sql.DB, out io.Writer, form string, show bool) (int, error) {
	rows, err := db.QueryContext(ctx, exactRecordingLookup, wordform.PronunciationKey(form))
	if err != nil {
		return 0, err
	}
	defer func() { _ = rows.Close() }()
	var last int64
	var count int
	for rows.Next() {
		var page int64
		var commons, evidence string
		if err := rows.Scan(&page, &commons, &evidence); err != nil {
			return 0, err
		}
		if page != last {
			count++
			last = page
		}
		if show {
			_, _ = fmt.Fprintf(out, "%s %s %s\n", form, commons, evidence)
		}
	}
	return count, rows.Err()
}
