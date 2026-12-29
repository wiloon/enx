package savedpage

import (
	"errors"
	"fmt"
	"net/url"
	"strings"

	"enx-api/platform/pageurl"
)

// errInvalidURL is returned for anything that is not an http(s) page with a host.
var errInvalidURL = errors.New("savedpage: invalid url")

// maxURLLength is the longest normalized URL that can be saved. A normal page
// address is a few hundred characters; 2048 is the length browsers and servers
// have long agreed on, so it is generous without being unbounded.
const maxURLLength = 2048

// maxRawURLLength bounds what forSave is willing to parse at all. It is looser
// than maxURLLength because normalization can shrink a link a great deal.
const maxRawURLLength = 4096

// errURLTooLong is returned for a URL longer than maxURLLength. It wraps
// errInvalidURL, so callers that only care "is this saveable" need one check.
var errURLTooLong = fmt.Errorf("%w: longer than %d characters", errInvalidURL, maxURLLength)

// forSave normalizes raw for saving and returns it with its host. It keeps a URL
// usable for reopening the page (ADR-032 Option C3); it is deliberately weaker
// than the redaction feedback applies for diagnostics.
func forSave(raw string) (normalized, host string, err error) {
	if len(raw) > maxRawURLLength {
		return "", "", errURLTooLong
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return "", "", errInvalidURL
	}
	u.User = nil
	u.Fragment = ""
	u.RawFragment = ""
	u.Host = strings.ToLower(u.Host)
	u.RawQuery = pageurl.WithoutTracking(u.RawQuery, u.Hostname())
	normalized = u.String()
	// Measured after normalization: a short page address that arrived with a
	// long tracking suffix is still a short page address.
	if len(normalized) > maxURLLength {
		return "", "", errURLTooLong
	}
	return normalized, u.Hostname(), nil
}
