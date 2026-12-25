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

func normalizeAccentLabel(label string) string {
	return strings.Join(strings.Fields(strings.ToLower(label)), "-")
}

// Wiktextract sound tags also carry grammar and usage labels, so only known
// English accent labels count from tags. The dedicated accent field is already typed.
func accentTagTier(label string) int {
	switch normalizeAccentLabel(label) {
	case "us", "general-american":
		return 2
	case "uk", "british", "received-pronunciation", "rp", "general-british",
		"england", "northern-england", "southern-england", "west-country", "east-anglia",
		"midlands", "west-midlands", "east-midlands", "yorkshire", "lancashire",
		"liverpool", "scouse", "manchester", "geordie", "newcastle",
		"london", "cockney", "estuary-english", "multicultural-london-english",
		"cornwall", "devon", "kent", "sussex", "essex", "cumbria", "northumbria", "cheshire",
		"birmingham", "bristol",
		"scotland", "scottish", "scots", "glasgow", "edinburgh", "highlands",
		"wales", "welsh", "cardiff",
		"ireland", "irish", "northern-ireland", "ulster", "dublin", "cork",
		"isle-of-man", "channel-islands", "jersey", "guernsey",
		"australia", "australian", "general-australian", "broad-australian", "cultivated-australian",
		"queensland", "south-australia", "victoria", "melbourne", "sydney",
		"new-zealand", "nz",
		"canada", "canadian", "newfoundland", "quebec", "maritimes", "nova-scotia",
		"ontario", "alberta", "british-columbia", "prairies",
		"american", "north-america", "african-american-vernacular", "aave", "appalachia",
		"baltimore", "boston", "california", "chicago", "eastern-us", "hawaii",
		"inland-northern-american", "louisiana", "mid-atlantic", "midwestern-us", "minnesota",
		"new-england", "new-orleans", "new-york", "nyc", "northern-us", "pacific-northwest",
		"philadelphia", "pittsburgh", "southern-us", "texas", "western-us",
		"india", "indian", "pakistan", "sri-lanka", "bangladesh", "nepal", "south-asia",
		"singapore", "malaysia", "malaysia-singapore", "hong-kong", "philippines", "philippine",
		"brunei", "myanmar", "thailand", "indonesia", "china", "japan", "korea", "taiwan",
		"southeast-asia", "east-asia",
		"south-africa", "general-south-african", "broad-south-african", "cultivated-south-african",
		"zimbabwe", "namibia", "kenya", "nigeria", "ghana", "uganda", "tanzania",
		"cameroon", "liberia", "sierra-leone", "west-africa", "east-africa", "southern-africa", "africa",
		"caribbean", "jamaica", "trinidad-and-tobago", "trinidad", "barbados", "bahamas",
		"guyana", "belize", "bermuda", "cayman-islands", "antigua", "grenada",
		"st-lucia", "saint-lucia", "st-vincent", "dominica", "montserrat",
		"turks-and-caicos", "virgin-islands",
		"falkland-islands", "gibraltar", "malta", "cyprus", "europe", "continental-europe", "commonwealth":
		return 1
	default:
		return 0
	}
}
