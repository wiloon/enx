package pinnedsentence

import (
	"encoding/json"
	"math"
	"net/url"
	"strings"
	"unicode"

	"enx-api/platform/pageurl"
)

func (c Create) Valid() bool {
	a := c.Anchor
	return strings.TrimSpace(c.RequestID) != "" && normalizedPage(c.BookKey) &&
		normalizedPage(a.SourceURL) && len(a.Sentence) > 0 && len(a.Sentence) <= 1024 &&
		strings.Join(strings.FieldsFunc(a.Sentence, readingWhitespace), " ") == a.Sentence &&
		validContext(a.Before) && validContext(a.After) &&
		validCount(a.Offset) && validCount(a.ArticleLength) && *a.Offset <= *a.ArticleLength &&
		a.Title != nil && a.OccurredAt != nil
}

// Match the whitespace that the extension's JavaScript normalization collapses.
func readingWhitespace(r rune) bool {
	return r == '\ufeff' || r != '\u0085' && unicode.IsSpace(r)
}

func validContext(raw *json.RawMessage) bool {
	if raw == nil {
		return false
	}
	// The producer slices UTF-16 strings and can leave an unpaired surrogate
	// at a boundary. Validate its unit count but keep the original JSON.
	var s string
	if json.Unmarshal(*raw, &s) != nil {
		return false
	}
	units := 0
	for _, r := range s {
		units++
		if r > 0xffff {
			units++
		}
	}
	return units <= 32
}

func validCount(n *float64) bool {
	return n != nil && *n >= 0 && *n == math.Trunc(*n)
}

func normalizedPage(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
		u.User != nil || u.Fragment != "" || u.ForceQuery || u.Path == "" ||
		u.Host != strings.ToLower(u.Host) || u.String() != raw ||
		strings.ContainsAny(raw, "#\\\t\r\n") || strings.ContainsAny(u.RawQuery, " '") {
		return false
	}
	if u.Scheme == "https" && u.Port() == "443" || u.Scheme == "http" && u.Port() == "80" {
		return false
	}
	for segment := range strings.SplitSeq(u.EscapedPath(), "/") {
		dots := strings.ReplaceAll(strings.ToLower(segment), "%2e", ".")
		if dots == "." || dots == ".." {
			return false
		}
	}
	return pageurl.WithoutTracking(u.RawQuery, u.Hostname()) == u.RawQuery
}
