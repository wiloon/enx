package wiktionarybuild

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

type snapshotOutcome struct {
	File           string          `json:"file"`
	Title          string          `json:"title,omitempty"`
	PageID         int64           `json:"page_id,omitempty"`
	Status         string          `json:"status"`
	Reason         string          `json:"reason,omitempty"`
	URL            string          `json:"url,omitempty"`
	Format         string          `json:"format,omitempty"`
	DescriptionURL string          `json:"description_url,omitempty"`
	License        string          `json:"license,omitempty"`
	LicenseURL     string          `json:"license_url,omitempty"`
	Credit         *snapshotCredit `json:"credit,omitempty"`
}

type snapshotProvenance struct {
	Version         int                 `json:"format_version"`
	Candidates      candidateProvenance `json:"candidate_provenance"`
	CandidateSHA256 string              `json:"candidate_sha256"`
	OutcomesSHA256  string              `json:"outcomes_sha256"`
}

// RunPronunciationSnapshot validates candidate JSONL and publishes Commons outcomes.
func RunPronunciationSnapshot(ctx context.Context, opts Options, source CommonsSource) error {
	if opts.Input == "" || opts.Out == "" {
		return errors.New("-input and -out are required")
	}
	if err := mustNotExist(opts.Out); err != nil {
		return err
	}
	files, footer, err := readSnapshotCandidates(ctx, opts.Input, nil)
	if err != nil {
		return err
	}
	if source == nil {
		source = NewCommonsSource(nil, nil)
	}
	results, err := source.Resolve(ctx, files)
	if err != nil {
		return err
	}
	if len(results) != len(files) {
		return errors.New("unexpected number of Commons outcomes")
	}
	tmp, cleanup, err := stageJSONL(opts.Out)
	if err != nil {
		return err
	}
	defer cleanup()
	hash := sha256.New()
	encoder := json.NewEncoder(io.MultiWriter(tmp, hash))
	for _, file := range files {
		if err := ctx.Err(); err != nil {
			return err
		}
		result, ok := results[file]
		if !ok || result.Title == "" || (result.PageID > 0) == (result.UnavailableReason != "") {
			return fmt.Errorf("no authoritative Commons outcome for %q", file)
		}
		row := snapshotOutcome{File: file, Title: result.Title, Status: "missing", Reason: result.UnavailableReason}
		if result.UnavailableReason == "" {
			row.PageID = result.PageID
			row.Status = "unsupported"
			address, _ := result.Original["url"].(string)
			format := originalFormat(result.Original)
			switch {
			case !validMediaURL(address):
				row.Reason = "invalid-original-url"
			case format == "":
				row.Reason = "unsupported-format"
			default:
				row.Reason = licenseEvidence(&row, result.Original)
				if row.Reason == "" {
					row.Status, row.URL, row.Format = "available", address, format
				}
			}
		}
		if err := encoder.Encode(row); err != nil {
			return err
		}
	}
	footer.OutcomesSHA256 = hex.EncodeToString(hash.Sum(nil))
	if err := json.NewEncoder(tmp).Encode(footer); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return publish(ctx, tmp.Name(), opts.Out)
}

func readSnapshotCandidates(ctx context.Context, path string, visit func(recordingCandidate) error) ([]string, snapshotProvenance, error) {
	footer := snapshotProvenance{Version: 1}
	want, err := listedSHA256(path)
	if err != nil {
		return nil, footer, err
	}
	input, err := os.Open(path)
	if err != nil {
		return nil, footer, err
	}
	defer func() { _ = input.Close() }()
	files := map[string]bool{}
	footer.CandidateSHA256, err = checkedInput(input, want, func(r io.Reader) error {
		return readLines(ctx, r, func(line []byte) error {
			if footer.Candidates.Version != 0 {
				return errors.New("record after candidate provenance")
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(line, &fields); err != nil {
				return err
			}
			if fields["format_version"] != nil || fields["source_date"] != nil || fields["input_sha256"] != nil {
				var provenance candidateProvenance
				if err := json.Unmarshal(line, &provenance); err != nil {
					return err
				}
				_, dateErr := time.Parse(time.DateOnly, provenance.SourceDate)
				digest, digestErr := hex.DecodeString(provenance.InputSHA256)
				if provenance.Version != 1 || dateErr != nil || digestErr != nil || len(digest) != sha256.Size ||
					fields["file"] != nil || fields["key"] != nil || fields["entry"] != nil || fields["recording"] != nil {
					return errors.New("invalid candidate provenance")
				}
				footer.Candidates = provenance
				return nil
			}
			var row recordingCandidate
			decoder := json.NewDecoder(bytes.NewReader(line))
			decoder.UseNumber()
			if err := decoder.Decode(&row); err != nil {
				return err
			}
			if !validCandidateEvidence(row) {
				return errors.New("candidate requires file, entry.word and a recording object")
			}
			if string(fields["key"]) == "null" {
				return errors.New("candidate key must be a string when present")
			}
			files[row.File] = true
			if visit != nil {
				return visit(row)
			}
			return nil
		})
	})
	if err == nil && footer.Candidates.Version == 0 {
		err = errors.New("missing candidate provenance")
	}
	keys := make([]string, 0, len(files))
	for file := range files {
		keys = append(keys, file)
	}
	slices.Sort(keys)
	return keys, footer, err
}

func validCandidateEvidence(row recordingCandidate) bool {
	return strings.TrimSpace(row.File) != "" && !strings.ContainsAny(row.File, "/\\\r\n") &&
		strings.TrimSpace(row.Entry.Word) != "" && row.Recording != nil
}

func validMediaURL(raw string) bool {
	u := httpURL(raw)
	return u != nil && u.Scheme == "https" && onHost(u, "upload.wikimedia.org") && u.Path != "" && u.Path != "/"
}

func httpURL(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Hostname() == "" || u.Scheme != "http" && u.Scheme != "https" {
		return nil
	}
	return u
}

func onHost(u *url.URL, host string) bool {
	port := "80"
	if u.Scheme == "https" {
		port = "443"
	}
	return strings.EqualFold(u.Host, host) || strings.EqualFold(u.Host, host+":"+port)
}

func originalFormat(original map[string]any) string {
	if original["mediatype"] != "AUDIO" {
		return ""
	}
	switch original["mime"] {
	case "audio/mpeg":
		return "mp3"
	case "audio/wav", "audio/x-wav", "audio/vnd.wave":
		return "wav"
	case "application/ogg", "audio/ogg":
		streams, _ := namedMetadata(original["metadata"], "streams").([]any)
		for _, stream := range streams {
			fields, _ := stream.(map[string]any)
			codec, _ := namedMetadata(fields["value"], "type").(string)
			if !strings.EqualFold(codec, "Vorbis") && !strings.EqualFold(codec, "Opus") {
				return ""
			}
		}
		if len(streams) > 0 {
			return "ogg"
		}
	}
	return ""
}

// The Action API represents each PHP metadata array as an array of name/value objects.
func namedMetadata(raw any, name string) any {
	fields, _ := raw.([]any)
	var value any
	found := false
	for _, item := range fields {
		field, _ := item.(map[string]any)
		if field["name"] == name {
			if found {
				return nil
			}
			value, found = field["value"], true
		}
	}
	return value
}
