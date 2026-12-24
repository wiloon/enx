package wiktionarybuild

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"reflect"
	"strings"
)

func readIndexSnapshot(ctx context.Context, path string) (map[string]snapshotOutcome, snapshotProvenance, string, error) {
	var footer snapshotProvenance
	want, err := listedSHA256(path)
	if err != nil {
		return nil, footer, "", err
	}
	input, err := os.Open(path)
	if err != nil {
		return nil, footer, "", err
	}
	defer func() { _ = input.Close() }()
	outcomes := map[string]snapshotOutcome{}
	canonical := map[int64]snapshotOutcome{}
	hash := sha256.New()
	sum, err := checkedInput(input, want, func(r io.Reader) error {
		return readLines(ctx, r, func(line []byte) error {
			if footer.Version != 0 {
				return errors.New("record after snapshot provenance")
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(line, &fields); err != nil {
				return err
			}
			if fields["format_version"] != nil {
				if err := json.Unmarshal(line, &footer); err != nil {
					return err
				}
				if footer.Version != 1 || fields["file"] != nil || fields["status"] != nil {
					return errors.New("invalid snapshot version or footer")
				}
				return nil
			}
			var row snapshotOutcome
			if err := json.Unmarshal(line, &row); err != nil || strings.TrimSpace(row.File) == "" || !validOutcome(row) {
				return fmt.Errorf("invalid outcome for %q", row.File)
			}
			if _, exists := outcomes[row.File]; exists {
				return fmt.Errorf("duplicate outcome for %q", row.File)
			}
			file := row.File
			row.File = ""
			if row.PageID > 0 {
				if prior, exists := canonical[row.PageID]; exists && !reflect.DeepEqual(prior, row) {
					return fmt.Errorf("conflicting Commons metadata for page %d", row.PageID)
				}
				canonical[row.PageID] = row
			}
			outcomes[file] = row
			_, _ = hash.Write(line)
			return nil
		})
	})
	if err == nil && (footer.Version != 1 || !strings.EqualFold(footer.OutcomesSHA256, hex.EncodeToString(hash.Sum(nil)))) {
		err = errors.New("missing snapshot footer or mismatched outcomes_sha256")
	}
	return outcomes, footer, sum, err
}

func validOutcome(row snapshotOutcome) bool {
	if !strings.HasPrefix(row.Title, "File:") || strings.TrimSpace(strings.TrimPrefix(row.Title, "File:")) == "" {
		return false
	}
	if row.Status == "available" {
		return row.PageID > 0 && row.Reason == "" && validMediaURL(row.URL) && validCredit(row) &&
			(row.Format == "mp3" || row.Format == "wav" || row.Format == "ogg")
	}
	if row.URL != "" || row.Format != "" || row.Credit != nil || row.License != "" || row.LicenseURL != "" || row.DescriptionURL != "" {
		return false
	}
	if row.Status == "missing" {
		return row.PageID == 0 && row.Reason == "missing"
	}
	switch row.Reason {
	case "invalid-original-url", "unsupported-format", "missing-description-page", "invalid-license", "conflicting-license", "unresolved-conditions", "missing-attribution":
		return row.Status == "unsupported" && row.PageID > 0
	}
	return false
}

func validCredit(row snapshotOutcome) bool {
	if !validDescriptionPage(httpURL(row.DescriptionURL)) || row.License == "" || licenseGrant(row.License) != row.License ||
		row.LicenseURL != "https://creativecommons.org"+licensePath(row.License)+"/" || row.Credit == nil ||
		(row.License != "CC0-1.0" && row.Credit.Display.Text == "") {
		return false
	}
	parts := []creditText{row.Credit.Display, row.Credit.Creator, row.Credit.Source}
	for name, notice := range row.Credit.Notices {
		switch name {
		case "CopyrightNotice", "LicenseNotice", "AttributionNotice", "Permission":
			parts = append(parts, notice)
		default:
			return false
		}
	}
	for _, part := range parts {
		if strings.Join(strings.Fields(part.Text), " ") != part.Text {
			return false
		}
		for _, link := range part.Links {
			if httpURL(link) == nil || strings.Contains(link, "\\") {
				return false
			}
		}
	}
	return true
}
