// Package pronunciation selects a default recording for an exact spoken form.
package pronunciation

import "strings"

type Recording struct {
	ID         int64  `json:"id"`
	URL        string `json:"url"`
	Source     string `json:"source"`
	SourceURL  string `json:"sourceUrl"`
	Author     string `json:"author"`
	License    string `json:"license"`
	LicenseURL string `json:"licenseUrl"`
	Credit     Credit `json:"credit"`
}

type Credit struct {
	Display CreditText            `json:"display"`
	Creator CreditText            `json:"creator"`
	Source  CreditText            `json:"source"`
	Notices map[string]CreditText `json:"notices,omitempty"`
}

type CreditText struct {
	Text  string   `json:"text"`
	Links []string `json:"links,omitempty"`
}

type Candidate struct {
	Recording Recording
	Accents   []string
}

// Select returns the default from eligible Commons pages (ADR-168).
func Select(pages map[int64]Candidate) *Recording {
	var best *Recording
	bestTier := 0
	for id, page := range pages {
		tier := accentTier(page.Accents)
		if best == nil || tier > bestTier || tier == bestTier && id < best.ID {
			best, bestTier = &page.Recording, tier
		}
	}
	return best
}

func accentTier(evidence []string) int {
	tier := 0
	for _, tag := range evidence {
		tag = strings.TrimSpace(tag)
		switch {
		case strings.EqualFold(tag, "US"), strings.EqualFold(tag, "General-American"):
			return 2
		case tag != "":
			tier = 1
		}
	}
	return tier
}
