package wiktionarybuild

import (
	"context"
	"database/sql"
	"encoding/json"
	"enx-api/dictionary/wordform"
	"enx-api/pronunciation"
	"errors"
	"fmt"
	"strings"
	"time"
)

const (
	maxRecordingRows = 256
	indexTimeout     = 250 * time.Millisecond
)

// PronunciationIndex reads the same versioned artifact the offline checker validates.
type PronunciationIndex struct{ db *sql.DB }

func OpenPronunciationIndex(path string) (*PronunciationIndex, error) {
	index := &PronunciationIndex{}
	if path == "" {
		return index, nil
	}
	dsn, err := sqliteURI(path, "mode=ro&immutable=1")
	if err != nil {
		return index, err
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return index, err
	}
	// Router instances don't own database shutdown. Release handles after reads.
	db.SetMaxIdleConns(0)
	db.SetMaxOpenConns(4)
	ctx, cancel := context.WithTimeout(context.Background(), indexTimeout)
	defer cancel()
	if err := checkIndexHeader(ctx, db); err != nil {
		return index, errors.Join(err, db.Close())
	}
	index.db = db
	return index, nil
}

// Resolve returns an empty result without error only for an exact-form miss.
func (i *PronunciationIndex) Resolve(ctx context.Context, word string) (*pronunciation.Recording, error) {
	if i.db == nil {
		return nil, errors.New("pronunciation index unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, indexTimeout)
	defer cancel()
	key := wordform.PronunciationKey(word)
	rows, err := i.db.QueryContext(ctx, exactRecordingLookup+" LIMIT ?", key, maxRecordingRows+1)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	pages := make(map[int64]pronunciation.Candidate)
	count := 0
	for rows.Next() {
		count++
		if count > maxRecordingRows {
			return nil, errors.New("pronunciation index row limit exceeded")
		}
		var id int64
		var commons sql.NullString
		var evidence string
		if err := rows.Scan(&id, &commons, &evidence); err != nil {
			return nil, err
		}
		row, valid := decodeStoredRecording(id, commons.String)
		candidate, eligible := decodeStoredEvidence(key, evidence)
		if !valid || !eligible {
			continue
		}
		page := pages[id]
		if page.Recording.ID == 0 {
			page.Recording = pronunciation.Recording{
				ID: id, URL: row.URL, Source: "wikimedia-commons", SourceURL: row.DescriptionURL,
				Author: row.Credit.Creator.Text, License: row.License, LicenseURL: row.LicenseURL, Credit: *row.Credit,
			}
		}
		if accent, ok := candidate.Recording["accent"].(string); ok {
			page.Accents = append(page.Accents, accent)
		}
		tags, _ := candidate.Recording["tags"].([]any)
		for _, tag := range tags {
			if name, ok := tag.(string); ok {
				page.Accents = append(page.Accents, name)
			}
		}
		pages[id] = page
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if count > 0 && len(pages) == 0 {
		return nil, fmt.Errorf("no eligible recording in %d index rows", count)
	}
	return pronunciation.Select(pages), nil
}

func decodeStoredRecording(id int64, data string) (snapshotOutcome, bool) {
	var row snapshotOutcome
	err := json.Unmarshal([]byte(data), &row)
	return row, err == nil && row.PageID == id && row.Status == "available" && validOutcome(row)
}

func decodeStoredEvidence(key, data string) (recordingCandidate, bool) {
	var row recordingCandidate
	decoder := json.NewDecoder(strings.NewReader(data))
	decoder.UseNumber()
	err := decoder.Decode(&row)
	return row, err == nil && json.Valid([]byte(data)) && row.Key == key && validIndexKey(key) && validCandidateEvidence(row)
}
