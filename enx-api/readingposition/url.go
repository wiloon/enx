package readingposition

import (
	"fmt"
	"net/netip"
	"net/url"
	"strconv"
	"strings"

	"enx-api/platform/pageurl"
)

// validPageKey checks the serialized browser URL used by savedPageKey.
// Keep it byte-for-byte, including escaped path bytes and query order.
func validPageKey(key string) bool {
	scheme, rest, ok := strings.Cut(key, "://")
	if !ok || (scheme != "https" && scheme != "http") || strings.Contains(key, "#") {
		return false
	}
	host, suffix, ok := strings.Cut(rest, "/")
	if !ok || !validAuthority(scheme, host) {
		return false
	}

	path, query, hasQuery := strings.Cut(suffix, "?")
	if !validURLBytes(path, "`{}^\\") || !validURLBytes(query, "'") {
		return false
	}
	for _, segment := range strings.Split(strings.ToLower(path), "/") {
		switch strings.ReplaceAll(segment, "%2e", ".") {
		case ".", "..":
			return false
		}
	}
	return !hasQuery || query != "" && pageurl.WithoutTracking(query, (&url.URL{Host: host}).Hostname()) == query
}

func validURLBytes(s, extra string) bool {
	for i := 0; i < len(s); i++ {
		if b := s[i]; b <= ' ' || b >= 0x7f || strings.ContainsRune("\"<>"+extra, rune(b)) {
			return false
		}
	}
	return true
}

func validAuthority(scheme, authority string) bool {
	if !validURLBytes(authority, "%/?@\\^|") {
		return false
	}
	u, err := url.Parse(scheme + "://" + authority)
	if err != nil || u.Hostname() == "" || authority != strings.ToLower(authority) {
		return false
	}
	host := u.Hostname()
	if strings.HasPrefix(authority, "[") {
		ip, err := netip.ParseAddr(host)
		if err != nil || !ip.Is6() || browserIPv6(ip) != host {
			return false
		}
		host = "[" + host + "]"
	} else if strings.ContainsAny(host, ":[]") || noncanonicalIPv4(host) {
		return false
	}
	if port := u.Port(); port != "" {
		number, err := strconv.ParseUint(port, 10, 16)
		if err != nil || strconv.FormatUint(number, 10) != port ||
			(scheme == "https" && number == 443) || (scheme == "http" && number == 80) {
			return false
		}
		host += ":" + port
	}
	return host == authority
}

func noncanonicalIPv4(host string) bool {
	// A numeric final label makes the browser interpret the host as IPv4.
	labels := strings.Split(strings.TrimSuffix(host, "."), ".")
	last := labels[len(labels)-1]
	digits, hex := strings.CutPrefix(last, "0x")
	alphabet := "0123456789"
	if hex {
		alphabet += "abcdef"
	}
	if last == "" || strings.Trim(digits, alphabet) != "" {
		return false
	}
	ip, err := netip.ParseAddr(host)
	return err != nil || !ip.Is4()
}

func browserIPv6(ip netip.Addr) string {
	if ip.Is4In6() {
		b := ip.Unmap().As4()
		return fmt.Sprintf("::ffff:%x:%x", uint16(b[0])<<8|uint16(b[1]), uint16(b[2])<<8|uint16(b[3]))
	}
	return ip.String()
}
