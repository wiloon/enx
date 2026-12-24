package wiktionarybuild

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"time"
)

// CommonsMetadata retains the API evidence for one canonical file. A nonempty
// UnavailableReason indicates explicit absence; resolved files have a PageID.
type CommonsMetadata struct {
	Title              string
	PageID             int64
	UnavailableReason  string
	Original           map[string]any
	Derivatives        []map[string]any
	DerivativesPresent bool
}

// CommonsSource resolves original candidate filenames, preserving each join key.
type CommonsSource interface {
	Resolve(context.Context, []string) (map[string]CommonsMetadata, error)
}

const commonsBatchSize = 10

type commonsSource struct {
	client *http.Client
	wait   func(context.Context, time.Duration) error
}

// NewCommonsSource accepts a transport and a cancellation-aware wait function.
// Nil dependencies use the standard HTTP transport and a context-aware timer.
func NewCommonsSource(transport http.RoundTripper, wait func(context.Context, time.Duration) error) CommonsSource {
	if wait == nil {
		wait = func(ctx context.Context, d time.Duration) error {
			timer := time.NewTimer(d)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-timer.C:
				return nil
			}
		}
	}
	return &commonsSource{client: &http.Client{Transport: transport, Timeout: 20 * time.Second}, wait: wait}
}

type commonsMapping struct{ From, To string }
type commonsPage struct {
	Title            string
	PageID           int64
	Missing, Invalid bool
	ImageInfo        []map[string]any
	VideoInfo        []map[string]any
}
type commonsResponse struct {
	Continue map[string]string
	Error    *struct{ Code string }
	Warnings map[string]any
	Query    struct {
		Normalized, Redirects []commonsMapping
		Pages                 []commonsPage
	}
}

func (s *commonsSource) Resolve(ctx context.Context, keys []string) (map[string]CommonsMetadata, error) {
	unique := make([]string, 0, len(keys))
	seen := map[string]bool{}
	for _, key := range keys {
		if !seen[key] {
			unique = append(unique, key)
			seen[key] = true
		}
	}
	result := make(map[string]CommonsMetadata, len(unique))
	all := newCommonsEvidence()
	for start := 0; start < len(unique); start += commonsBatchSize {
		batch := unique[start:min(start+commonsBatchSize, len(unique))]
		evidence, err := s.batch(ctx, batch)
		if err != nil {
			return nil, err
		}
		for _, key := range batch {
			title, err := evidence.resolve("File:" + key)
			if err != nil {
				return nil, err
			}
			if _, ok := evidence.pages[title]; !ok {
				return nil, fmt.Errorf("Commons omitted %q", key)
			}
		}
		for from, to := range evidence.aliases {
			if err := all.addAlias(commonsMapping{from, to}); err != nil {
				return nil, err
			}
		}
		for _, page := range evidence.pages {
			if err := all.addPage(page); err != nil {
				return nil, err
			}
		}
	}
	for _, key := range unique {
		title, err := all.resolve("File:" + key)
		if err != nil {
			return nil, err
		}
		page, ok := all.pages[title]
		if !ok {
			return nil, fmt.Errorf("Commons omitted %q", key)
		}
		result[key] = page
	}
	return result, ctx.Err()
}

type commonsEvidence struct {
	aliases map[string]string
	pages   map[string]CommonsMetadata
	ids     map[int64]string
}

func newCommonsEvidence() *commonsEvidence {
	return &commonsEvidence{map[string]string{}, map[string]CommonsMetadata{}, map[int64]string{}}
}
func (e *commonsEvidence) addAlias(m commonsMapping) error {
	if old, ok := e.aliases[m.From]; m.From == "" || m.To == "" || (ok && old != m.To) {
		return fmt.Errorf("ambiguous Commons mapping for %q", m.From)
	}
	e.aliases[m.From] = m.To
	return nil
}
func (e *commonsEvidence) resolve(title string) (string, error) {
	visited := map[string]bool{}
	for e.aliases[title] != "" {
		if _, exists := e.pages[title]; exists || visited[title] {
			return "", fmt.Errorf("ambiguous Commons identity %q", title)
		}
		visited[title] = true
		title = e.aliases[title]
	}
	return title, nil
}
func (e *commonsEvidence) addPage(page CommonsMetadata) error {
	if page.PageID > 0 {
		if old, ok := e.ids[page.PageID]; ok && old != page.Title {
			return fmt.Errorf("conflicting Commons page ID %d", page.PageID)
		}
		e.ids[page.PageID] = page.Title
	}
	if old, ok := e.pages[page.Title]; ok {
		if old.PageID != page.PageID || old.UnavailableReason != page.UnavailableReason {
			return fmt.Errorf("conflicting Commons identity %q", page.Title)
		}
		if err := mergeCommonsFields(old.Original, page.Original); err != nil {
			return err
		}
		if page.DerivativesPresent {
			if old.DerivativesPresent && (old.Derivatives == nil) != (page.Derivatives == nil) {
				return fmt.Errorf("conflicting Commons derivatives for %q", page.Title)
			}
			old.DerivativesPresent = true
			if page.Derivatives != nil && old.Derivatives == nil {
				old.Derivatives = make([]map[string]any, 0)
			}
		}
		for _, derivative := range page.Derivatives {
			if err := addCommonsDerivative(&old, derivative); err != nil {
				return err
			}
		}
		page = old
	}
	e.pages[page.Title] = page
	return nil
}

func mergeCommonsFields(dst, src map[string]any) error {
	for k, v := range src {
		if old, ok := dst[k]; ok {
			if left, isMap := old.(map[string]any); isMap {
				if right, ok := v.(map[string]any); ok {
					if err := mergeCommonsFields(left, right); err != nil {
						return err
					}
					continue
				}
			}
			if !reflect.DeepEqual(old, v) {
				return fmt.Errorf("conflicting Commons evidence for %q", k)
			}
		} else {
			dst[k] = v
		}
	}
	return nil
}

func addCommonsDerivative(page *CommonsMetadata, derivative map[string]any) error {
	src, _ := derivative["src"].(string)
	for _, old := range page.Derivatives {
		if reflect.DeepEqual(old, derivative) {
			return nil
		}
		if src != "" && old["src"] == src {
			return mergeCommonsFields(old, derivative)
		}
	}
	page.Derivatives = append(page.Derivatives, derivative)
	return nil
}

func parseCommonsPage(p commonsPage) (CommonsMetadata, error) {
	page := CommonsMetadata{Title: p.Title, PageID: p.PageID, Original: map[string]any{}}
	if p.Invalid || !strings.HasPrefix(p.Title, "File:") {
		return page, fmt.Errorf("invalid Commons identity %q", p.Title)
	}
	if p.Missing {
		if p.PageID > 0 || len(p.ImageInfo)+len(p.VideoInfo) > 0 {
			return page, fmt.Errorf("conflicting Commons absence %q", p.Title)
		}
		page.UnavailableReason = "missing"
	} else if p.PageID <= 0 {
		return page, fmt.Errorf("missing Commons page ID for %q", p.Title)
	}
	for _, infos := range [][]map[string]any{p.ImageInfo, p.VideoInfo} {
		if len(infos) > 1 {
			return page, fmt.Errorf("multiple Commons file versions for %q", p.Title)
		}
		for _, info := range infos {
			if raw, ok := info["derivatives"]; ok {
				page.DerivativesPresent = true
				if raw != nil {
					page.Derivatives = make([]map[string]any, 0)
					derivatives, ok := raw.([]any)
					if !ok {
						return page, fmt.Errorf("invalid Commons derivatives")
					}
					for _, value := range derivatives {
						derivative, ok := value.(map[string]any)
						if !ok {
							return page, fmt.Errorf("invalid Commons derivative")
						}
						if err := addCommonsDerivative(&page, derivative); err != nil {
							return page, err
						}
					}
				}
				delete(info, "derivatives")
			}
			if err := mergeCommonsFields(page.Original, info); err != nil {
				return page, err
			}
		}
	}
	return page, nil
}

func (s *commonsSource) batch(ctx context.Context, keys []string) (*commonsEvidence, error) {
	titles := make([]string, len(keys))
	for i, key := range keys {
		if strings.Contains(key, "|") {
			return nil, fmt.Errorf("invalid Commons filename %q", key)
		}
		titles[i] = "File:" + key
	}
	query := url.Values{"action": {"query"}, "format": {"json"}, "formatversion": {"2"}, "redirects": {"1"}, "maxlag": {"5"}, "titles": {strings.Join(titles, "|")}, "prop": {"imageinfo|videoinfo"}, "iiprop": {"url|mime|mediatype|metadata|commonmetadata|extmetadata"}, "viprop": {"derivatives|metadata|commonmetadata|mime|mediatype|url"}}
	evidence := newCommonsEvidence()
	seen := map[string]bool{}
	var continuation map[string]string
	for {
		for key, value := range continuation {
			query.Set(key, value)
		}
		response, err := s.request(ctx, query)
		if err != nil {
			return nil, err
		}
		for _, mappings := range [][]commonsMapping{response.Query.Normalized, response.Query.Redirects} {
			for _, m := range mappings {
				if err := evidence.addAlias(m); err != nil {
					return nil, err
				}
			}
		}
		for _, p := range response.Query.Pages {
			page, err := parseCommonsPage(p)
			if err != nil {
				return nil, err
			}
			if err = evidence.addPage(page); err != nil {
				return nil, err
			}
		}
		if len(response.Continue) == 0 {
			for from := range evidence.aliases {
				if _, err := evidence.resolve(from); err != nil {
					return nil, err
				}
			}
			return evidence, nil
		}
		token, _ := json.Marshal(response.Continue)
		if seen[string(token)] {
			return nil, fmt.Errorf("repeated Commons continuation")
		}
		seen[string(token)] = true
		for key := range continuation {
			query.Del(key)
		}
		for key := range response.Continue {
			if query.Has(key) {
				return nil, fmt.Errorf("invalid Commons continuation key %q", key)
			}
		}
		continuation = response.Continue
	}
}

func (s *commonsSource) request(ctx context.Context, query url.Values) (commonsResponse, error) {
	var last error
	for attempt := 0; attempt < 3; attempt++ {
		if err := ctx.Err(); err != nil {
			return commonsResponse{}, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://commons.wikimedia.org/w/api.php?"+query.Encode(), nil)
		if err != nil {
			return commonsResponse{}, err
		}
		req.Header.Set("User-Agent", "ENX-pronunciation-build/1.0 (https://github.com/wiloon/enx; support@catglish.com)")
		resp, err := s.client.Do(req)
		delay := time.Duration(1<<attempt) * time.Second
		if err != nil {
			last = err
		} else {
			var body commonsResponse
			if resp.StatusCode == http.StatusOK {
				decoder := json.NewDecoder(resp.Body)
				decoder.UseNumber()
				err = decoder.Decode(&body)
			}
			_ = resp.Body.Close()
			if err != nil {
				return body, err
			}
			switch {
			case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500:
				last = fmt.Errorf("Commons HTTP %d", resp.StatusCode)
			case resp.StatusCode != http.StatusOK:
				return body, fmt.Errorf("Commons HTTP %d", resp.StatusCode)
			case body.Error != nil:
				last = fmt.Errorf("Commons API error: %s", body.Error.Code)
				if body.Error.Code != "maxlag" && body.Error.Code != "ratelimited" {
					return body, last
				}
			case len(body.Warnings) > 0:
				return body, fmt.Errorf("Commons API warnings: %v", body.Warnings)
			default:
				return body, nil
			}
			retry := resp.Header.Get("Retry-After")
			if seconds, err := strconv.Atoi(retry); err == nil && seconds >= 0 {
				if seconds > 120 {
					return body, last
				}
				delay = max(delay, time.Duration(seconds)*time.Second)
			} else if date, err := http.ParseTime(retry); err == nil {
				delay = max(delay, time.Until(date))
			}
		}
		if ctx.Err() != nil {
			return commonsResponse{}, ctx.Err()
		}
		if attempt == 2 || delay > 2*time.Minute {
			break
		}
		if err := s.wait(ctx, delay); err != nil {
			return commonsResponse{}, err
		}
	}
	return commonsResponse{}, last
}
