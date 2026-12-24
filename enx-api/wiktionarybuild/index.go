package wiktionarybuild

import (
	"context"
	"database/sql"
	"encoding/json"
	"enx-api/dictionary/wordform"
	"errors"
	"fmt"
	"strings"
)

const (
	indexSchemaVersion  = "1"
	indexBuilderVersion = "1"
)

const (
	indexMetaDDL       = `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`
	indexRecordingsDDL = `CREATE TABLE recordings (page_id INTEGER PRIMARY KEY, commons TEXT NOT NULL)`
	indexEvidenceDDL   = `CREATE TABLE evidence (key TEXT NOT NULL, page_id INTEGER NOT NULL REFERENCES recordings, candidate TEXT NOT NULL)`
	indexLookupDDL     = `CREATE UNIQUE INDEX pronunciation_lookup ON evidence(key, page_id, candidate)`
	indexSchema        = indexMetaDDL + ";" + indexRecordingsDDL + ";" + indexEvidenceDDL + ";" + indexLookupDDL
)

// Only positive recording-local claims can disagree. Entry context is not
// evidence of the pronunciation or sense spoken by a recording.
const conflictingRecordingEvidence = `
SELECT key, page_id FROM evidence GROUP BY key, page_id
HAVING count(DISTINCT nullif(trim(candidate ->> '$.recording.ipa'), '')) > 1
    OR count(DISTINCT nullif(trim(candidate ->> '$.recording.accent'), '')) > 1
    OR count(DISTINCT nullif(trim(candidate ->> '$.recording.pos'), '')) > 1
    OR count(DISTINCT nullif(trim(candidate ->> '$.recording.sense'), '')) > 1
    OR count(DISTINCT nullif((SELECT json_group_array(value ORDER BY value)
        FROM json_each(candidate, '$.recording.tags') WHERE type <> 'null'), '[]')) > 1
`

func validIndexKey(key string) bool {
	return strings.TrimSpace(key) != "" && key == wordform.PronunciationKey(key)
}

type IndexOptions struct{ Candidates, Snapshot, Out string }

// RunPronunciationIndex replays an offline snapshot and publishes a new SQLite file.
func RunPronunciationIndex(ctx context.Context, opts IndexOptions) error {
	if opts.Candidates == "" || opts.Snapshot == "" || opts.Out == "" {
		return errors.New("-candidates, -snapshot and -out are required")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := mustNotExist(opts.Out); err != nil {
		return err
	}
	outcomes, snapshot, sum, err := readIndexSnapshot(ctx, opts.Snapshot)
	if err != nil {
		return err
	}
	tmp, cleanup, err := stageJSONL(opts.Out)
	if err != nil {
		return err
	}
	defer cleanup()
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := writeIndex(ctx, tmp.Name(), opts.Candidates, outcomes, snapshot, sum); err != nil {
		return err
	}
	return publish(ctx, tmp.Name(), opts.Out)
}

func writeIndex(ctx context.Context, path, candidates string, outcomes map[string]snapshotOutcome, snapshot snapshotProvenance, sum string) (err error) {
	dsn, err := sqliteURI(path, "mode=rw")
	if err != nil {
		return err
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()
	// The unpublished database can be discarded wholesale on failure.
	if _, err := db.ExecContext(ctx, "PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;"+indexSchema); err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	files, provenance, err := readSnapshotCandidates(ctx, candidates, func(candidate recordingCandidate) error {
		row, ok := outcomes[candidate.File]
		if !ok {
			return fmt.Errorf("missing outcomes: %q", candidate.File)
		}
		if candidate.Key == "" || row.Status != "available" {
			return nil
		}
		if !validIndexKey(candidate.Key) {
			return fmt.Errorf("invalid pronunciation key %q", candidate.Key)
		}
		commons, err := json.Marshal(row)
		if err != nil {
			return err
		}
		data, err := json.Marshal(candidate)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO recordings VALUES (?, ?)", row.PageID, string(commons)); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO evidence VALUES (?, ?, ?)", candidate.Key, row.PageID, string(data))
		return err
	})
	if err != nil {
		return err
	}
	switch {
	case len(outcomes) != len(files):
		return errors.New("extra outcome in snapshot")
	case snapshot.Candidates != provenance.Candidates:
		return errors.New("mismatched candidate provenance")
	case !strings.EqualFold(snapshot.CandidateSHA256, provenance.CandidateSHA256):
		return errors.New("mismatched candidate_sha256")
	}
	_, err = tx.ExecContext(ctx, `
DELETE FROM evidence WHERE (key, page_id) IN (`+conflictingRecordingEvidence+`);
DELETE FROM recordings WHERE page_id NOT IN (SELECT page_id FROM evidence);
`)
	if err != nil {
		return err
	}
	for _, fact := range []metaRow{
		{"schema_version", indexSchemaVersion}, {"builder_version", indexBuilderVersion},
		{"source_date", provenance.Candidates.SourceDate}, {"input_sha256", provenance.Candidates.InputSHA256},
		{"candidate_sha256", provenance.CandidateSHA256}, {"snapshot_sha256", sum}, {"outcomes_sha256", snapshot.OutcomesSHA256},
	} {
		if _, err := tx.ExecContext(ctx, "INSERT INTO meta VALUES (?, ?)", fact.key, fact.value); err != nil {
			return err
		}
	}
	return tx.Commit()
}
