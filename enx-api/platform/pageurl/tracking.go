package pageurl

import (
	"regexp"
	"strings"
)

// isTrackingParam reports whether key is a campaign / click-id parameter that
// identifies how the user arrived, not which page it is.
func isTrackingParam(key string, onX bool) bool {
	key = strings.ToLower(key)
	if onX && (key == "s" || key == "t") {
		// X's share button appends ?s=20&t=<token>. Only on X: elsewhere
		// these are real parameters (t=90 is a video timestamp).
		return true
	}
	return strings.HasPrefix(key, "utm_") ||
		strings.HasPrefix(key, "mc_") ||
		key == "fbclid" ||
		key == "gclid"
}

var xHost = regexp.MustCompile(`(^|\.)(x|twitter)\.com$`)

func isXHost(host string) bool {
	return xHost.MatchString(host)
}

// WithoutTracking filters the raw query rather than re-encoding it, so the
// surviving parameters keep their original order and escaping.
func WithoutTracking(rawQuery, hostname string) string {
	onX := isXHost(hostname)
	if rawQuery == "" {
		return ""
	}
	var kept []string
	for _, pair := range strings.Split(rawQuery, "&") {
		key, _, _ := strings.Cut(pair, "=")
		if pair == "" || isTrackingParam(key, onX) {
			continue
		}
		kept = append(kept, pair)
	}
	return strings.Join(kept, "&")
}
