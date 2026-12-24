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
	Tags      []string
}

// Select returns the default from eligible Commons pages (ADR-168).
func Select(pages map[int64]Candidate) *Recording {
	var best *Recording
	bestTier := 0
	for id, page := range pages {
		tier := accentTier(page.Accents, page.Tags)
		if best == nil || tier > bestTier || tier == bestTier && id < best.ID {
			best, bestTier = &page.Recording, tier
		}
	}
	return best
}

func accentTier(accents, tags []string) int {
	tier := 0
	for _, accent := range accents {
		if strings.TrimSpace(accent) != "" {
			tier = max(tier, 1, accentTagTier(accent))
		}
	}
	for _, tag := range tags {
		tier = max(tier, accentTagTier(tag))
	}
	return tier
}

// Wiktextract sound tags also carry grammar and usage labels, so only known
// accent labels count from tags. The dedicated accent field is already typed.
func accentTagTier(label string) int {
	switch strings.ToLower(strings.TrimSpace(label)) {
	case "us", "general-american":
		return 2
	case "uk", "received-pronunciation", "australia", "canada", "ireland", "scotland",
		"wales", "new-zealand", "south-africa", "india":
		return 1
	default:
		return 0
	}
}
