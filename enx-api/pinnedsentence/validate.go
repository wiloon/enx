package pinnedsentence

import (
	"net/url"
	"strings"

	"enx-api/platform/pageurl"
)

func (c Create) Valid() bool {
	return strings.TrimSpace(c.RequestID) != "" && normalizedPage(c.BookKey) &&
		normalizedPage(c.Anchor.SourceURL) && c.Anchor.Valid()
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
