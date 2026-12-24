package wiktionarybuild

import (
	"fmt"
	"net/url"
	"strings"
	"unicode"

	"golang.org/x/net/html"
)

type creditText struct {
	Text  string   `json:"text"`
	Links []string `json:"links,omitempty"`
}

type snapshotCredit struct {
	Display creditText            `json:"display"`
	Creator creditText            `json:"creator"`
	Source  creditText            `json:"source"`
	Notices map[string]creditText `json:"notices,omitempty"`
}

func licenseEvidence(row *snapshotOutcome, original map[string]any) string {
	description, _ := original["descriptionurl"].(string)
	page := httpURL(description)
	if !validDescriptionPage(page) {
		return "missing-description-page"
	}
	meta, _ := original["extmetadata"].(map[string]any)
	value := func(field string) any {
		raw, exists := meta[field]
		if !exists {
			return nil
		}
		wrapped, _ := raw.(map[string]any)
		if v, ok := wrapped["value"]; ok {
			return v
		}
		// Keep malformed wrappers visible to the licensing checks.
		return struct{}{}
	}
	grant := licenseGrant(value("LicenseShortName"))
	path := licensePath(grant)
	address, _ := value("LicenseUrl").(string)
	deed := httpURL(address)
	if grant == "" || deed == nil || !onHost(deed, "creativecommons.org") ||
		deed.RawQuery != "" || deed.ForceQuery || deed.Fragment != "" ||
		strings.TrimSuffix(deed.EscapedPath(), "/") != path {
		return "invalid-license"
	}
	for _, field := range []string{"License", "UsageTerms"} {
		if v := value(field); hasMetadata(v) && licenseGrant(v) != grant {
			return "conflicting-license"
		}
	}
	by := grant != "CC0-1.0"
	for field, want := range map[string]bool{"NonFree": false, "AttributionRequired": by, "Copyrighted": by} {
		if v := value(field); hasMetadata(v) && !strings.EqualFold(strings.TrimSpace(fmt.Sprint(v)), fmt.Sprint(want)) {
			return "conflicting-license"
		}
	}
	permission := value("Permission")
	if hasMetadata(value("Restrictions")) || hasMetadata(permission) && licenseGrant(permission) != grant {
		return "unresolved-conditions"
	}
	creator := sanitizeCredit(value("Artist"), page)
	source := sanitizeCredit(value("Credit"), page)
	display := sanitizeCredit(value("Attribution"), page)
	if display.Text == "" {
		if by && (hasMetadata(value("Attribution")) || !namedCreator(creator.Text)) {
			return "missing-attribution"
		}
		display.Text = creator.Text + source.Text
		if creator.Text != "" && source.Text != "" {
			display.Text = creator.Text + " / " + source.Text
		}
		display.Links = append(append([]string(nil), creator.Links...), source.Links...)
	}
	notices := map[string]creditText{}
	for _, field := range []string{"CopyrightNotice", "LicenseNotice", "AttributionNotice", "Permission"} {
		if notice := sanitizeCredit(value(field), page); notice.Text != "" || len(notice.Links) > 0 {
			notices[field] = notice
		}
	}
	row.DescriptionURL, row.License, row.LicenseURL = description, grant, "https://creativecommons.org"+path+"/"
	row.Credit = &snapshotCredit{display, creator, source, notices}
	return ""
}

func validDescriptionPage(page *url.URL) bool {
	return page != nil && onHost(page, "commons.wikimedia.org") &&
		strings.HasPrefix(page.Path, "/wiki/File:") && page.Path != "/wiki/File:"
}

func licensePath(grant string) string {
	path := "/publicdomain/zero/1.0"
	if strings.HasPrefix(grant, "CC-BY-") {
		version := strings.LastIndex(grant, "-")
		path = "/licenses/" + strings.ToLower(grant[3:version]) + "/" + grant[version+1:]
	}
	return path
}

func hasMetadata(value any) bool {
	switch v := value.(type) {
	case nil:
		return false
	case string:
		return strings.TrimSpace(v) != ""
	case []any:
		return len(v) > 0
	default:
		return true
	}
}

func licenseGrant(value any) string {
	raw, _ := value.(string)
	label := strings.Join(strings.Fields(strings.ToLower(raw)), " ")
	switch label {
	case "cc0", "cc0-1.0", "cc0 1.0", "cc-zero", "creative commons zero, public domain dedication":
		return "CC0-1.0"
	}
	for _, version := range []string{"3.0", "4.0"} {
		prefix, ok := strings.CutSuffix(label, version)
		if !ok {
			continue
		}
		switch prefix {
		case "cc-by-", "cc by ", "creative commons attribution ":
			return "CC-BY-" + version
		case "cc-by-sa-", "cc by-sa ", "creative commons attribution-share alike ", "creative commons attribution-sharealike ":
			return "CC-BY-SA-" + version
		}
	}
	return ""
}

func namedCreator(name string) bool {
	switch strings.ToLower(name) {
	case "unknown", "unknown author", "author unknown", "anonymous", "own work", "n/a":
		return false
	}
	return strings.ContainsFunc(name, unicode.IsLetter)
}

func sanitizeCredit(value any, page *url.URL) creditText {
	raw, _ := value.(string)
	root, err := html.Parse(strings.NewReader(raw))
	if err != nil {
		return creditText{}
	}
	var text strings.Builder
	var links []string
	var visit func(*html.Node)
	visit = func(n *html.Node) {
		if n.Type == html.TextNode {
			text.WriteString(n.Data)
		}
		switch n.DataAtom.String() {
		case "script", "style", "template", "iframe", "noscript":
			return
		case "div", "p", "br", "li", "tr", "td":
			text.WriteByte(' ')
			defer text.WriteByte(' ')
		case "a":
			for _, attr := range n.Attr {
				if attr.Key == "href" && strings.TrimSpace(attr.Val) != "" && !strings.Contains(attr.Val, "\\") {
					if link, err := page.Parse(attr.Val); err == nil && httpURL(link.String()) != nil {
						links = append(links, link.String())
					}
				}
			}
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			visit(child)
		}
	}
	visit(root)
	return creditText{strings.Join(strings.Fields(text.String()), " "), links}
}
