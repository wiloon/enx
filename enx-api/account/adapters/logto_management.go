package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"enx-api/account"
	"enx-api/config"
)

const logtoRevokeScopes = "read:users update:users"

// LogtoManagement is the Logto Management API adapter for account lifecycle
// actions on the configured issuer's tenant. Only session revocation is
// enabled; deletion (#2789) and disable/restore (#2790) remain unavailable.
type LogtoManagement struct {
	tokenURL     string
	apiBaseURL   string
	clientID     string
	clientSecret config.Secret
	resource     string
	HTTP         *http.Client
}

var (
	_ account.ExternalIdentity     = (*LogtoManagement)(nil)
	_ account.CapabilityReporter   = (*LogtoManagement)(nil)
	_ account.CutoffSessionRevoker = (*LogtoManagement)(nil)
)

// NewLogtoManagement builds a Management API client bound to issuer's tenant.
func NewLogtoManagement(issuer string, cfg config.LogtoManagement, allowLoopbackHTTP bool) (*LogtoManagement, error) {
	tokenURL, apiBaseURL, err := config.ResolveLogtoManagementEndpoints(issuer, allowLoopbackHTTP)
	if err != nil {
		return nil, fmt.Errorf("logto management: %w", err)
	}
	if strings.TrimSpace(cfg.ClientID) == "" || strings.TrimSpace(cfg.ClientSecret.Reveal()) == "" || strings.TrimSpace(cfg.Resource) == "" {
		return nil, errors.New("logto management: client credentials and resource are required")
	}
	return &LogtoManagement{
		tokenURL:     tokenURL,
		apiBaseURL:   apiBaseURL,
		clientID:     cfg.ClientID,
		clientSecret: cfg.ClientSecret,
		resource:     cfg.Resource,
		HTTP: &http.Client{
			Timeout:       15 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

func (l *LogtoManagement) Capabilities() account.ExternalCapabilities {
	return account.ExternalCapabilities{RevokeSessions: true}
}

func (l *LogtoManagement) DeleteUser(context.Context, string) error  { return account.ErrNotConfigured }
func (l *LogtoManagement) DisableUser(context.Context, string) error { return account.ErrNotConfigured }
func (l *LogtoManagement) EnableUser(context.Context, string) error  { return account.ErrNotConfigured }

func (l *LogtoManagement) RevokeSessions(ctx context.Context, authSubject string) error {
	_, err := l.RevokeSessionsWithCutoff(ctx, authSubject)
	return err
}

// RevokeSessionsWithCutoff ends every hosted session, then lists all remaining
// grants with no session filter and revokes each one. The returned cutoff comes
// from the uncached issuer Date header of Logto's last cleanup response.
func (l *LogtoManagement) RevokeSessionsWithCutoff(ctx context.Context, authSubject string) (int64, error) {
	if strings.TrimSpace(authSubject) == "" {
		return 0, errors.New("logto management: empty auth subject")
	}
	token, err := l.exchangeToken(ctx)
	if err != nil {
		return 0, err
	}
	escapedUser := url.PathEscape(authSubject)

	sessionsBody, _, err := l.do(ctx, token, http.MethodGet, "/users/"+escapedUser+"/sessions", http.StatusOK)
	if err != nil {
		return 0, err
	}
	sessionIDs, err := decodeLogtoSessions(sessionsBody)
	if err != nil {
		return 0, err
	}
	for _, sid := range sessionIDs {
		if _, _, err := l.do(ctx, token, http.MethodDelete, "/users/"+escapedUser+"/sessions/"+url.PathEscape(sid), http.StatusNoContent); err != nil {
			return 0, err
		}
	}

	grantsBody, lastHeaders, err := l.do(ctx, token, http.MethodGet, "/users/"+escapedUser+"/grants", http.StatusOK)
	if err != nil {
		return 0, err
	}
	grantIDs, err := decodeLogtoGrants(grantsBody)
	if err != nil {
		return 0, err
	}
	for _, gid := range grantIDs {
		_, lastHeaders, err = l.do(ctx, token, http.MethodDelete, "/users/"+escapedUser+"/grants/"+url.PathEscape(gid), http.StatusNoContent)
		if err != nil {
			return 0, err
		}
	}
	return extractIssuerCutoff(lastHeaders)
}

func (l *LogtoManagement) exchangeToken(ctx context.Context) (string, error) {
	form := url.Values{
		"grant_type": {"client_credentials"},
		"resource":   {l.resource},
		"scope":      {logtoRevokeScopes},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, l.tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Cache-Control", "no-cache, no-store")
	req.Header.Set("Pragma", "no-cache")
	req.SetBasicAuth(url.QueryEscape(l.clientID), url.QueryEscape(l.clientSecret.Reveal()))

	resp, err := l.HTTP.Do(req)
	if err != nil {
		return "", fmt.Errorf("logto management: token exchange: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", fmt.Errorf("logto management: read token response: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("logto management: token exchange: status %d", resp.StatusCode)
	}
	var out struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.Unmarshal(body, &out); err != nil || strings.TrimSpace(out.AccessToken) == "" {
		return "", errors.New("logto management: token response missing access_token")
	}
	return out.AccessToken, nil
}

func (l *LogtoManagement) do(ctx context.Context, token, method, path string, wantStatus int) ([]byte, http.Header, error) {
	status, data, headers, err := doBearerRequest(ctx, l.HTTP, "logto management", l.apiBaseURL, token, method, path, nil, map[string]string{
		"Cache-Control": "no-cache, no-store",
		"Pragma":        "no-cache",
	})
	if err != nil {
		return nil, nil, err
	}
	if status != wantStatus {
		return nil, nil, fmt.Errorf("logto management: %s %s: unexpected status %d (want %d)", method, routeOf(path), status, wantStatus)
	}
	if err := checkUncachedResponse(headers); err != nil {
		return nil, nil, err
	}
	return data, headers, nil
}

func decodeLogtoSessions(body []byte) ([]string, error) {
	var resp struct {
		Sessions []struct {
			ID         string `json:"id"`
			PayloadUID string `json:"payloadUid"`
			Payload    struct {
				UID string `json:"uid"`
			} `json:"payload"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("logto management: decode sessions: %w", err)
	}
	if resp.Sessions == nil {
		return nil, errors.New("logto management: sessions response missing sessions list")
	}
	ids := make([]string, 0, len(resp.Sessions))
	for _, s := range resp.Sessions {
		id := s.Payload.UID
		if id == "" {
			id = s.PayloadUID
		}
		if id == "" {
			id = s.ID
		}
		if id == "" {
			return nil, errors.New("logto management: session entry missing id")
		}
		ids = append(ids, id)
	}
	return ids, nil
}

func decodeLogtoGrants(body []byte) ([]string, error) {
	var resp struct {
		Grants []struct {
			ID string `json:"id"`
		} `json:"grants"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("logto management: decode grants: %w", err)
	}
	if resp.Grants == nil {
		return nil, errors.New("logto management: grants response missing grants list")
	}
	ids := make([]string, 0, len(resp.Grants))
	for _, g := range resp.Grants {
		if g.ID == "" {
			return nil, errors.New("logto management: grant entry missing id")
		}
		ids = append(ids, g.ID)
	}
	return ids, nil
}

func checkUncachedResponse(h http.Header) error {
	if len(h.Values("Age")) > 0 {
		return errors.New("logto management: cleanup response was served from cache (Age header present)")
	}
	if len(h.Values("Via")) > 0 {
		return errors.New("logto management: cleanup response passed through a proxy (Via header present)")
	}
	for _, name := range []string{"X-Cache", "X-Cache-Status", "X-Proxy-Cache", "CF-Cache-Status", "Cache-Status"} {
		for _, v := range h.Values(name) {
			upper := strings.ToUpper(v)
			if strings.Contains(upper, "HIT") || strings.Contains(upper, "STALE") || strings.Contains(upper, "REVALIDATED") {
				return fmt.Errorf("logto management: cleanup response was cached (%s)", name)
			}
		}
	}
	for _, v := range h.Values("Warning") {
		if strings.HasPrefix(strings.TrimSpace(v), "1") {
			return errors.New("logto management: cleanup response carried a cache Warning header")
		}
	}
	return nil
}

func extractIssuerCutoff(h http.Header) (int64, error) {
	dates := h.Values("Date")
	if len(dates) != 1 || strings.TrimSpace(dates[0]) == "" {
		return 0, errors.New("logto management: cleanup response missing usable Date header")
	}
	t, err := http.ParseTime(dates[0])
	if err != nil {
		return 0, fmt.Errorf("logto management: cleanup response has invalid Date header: %w", err)
	}
	cutoff := t.Unix()
	if cutoff <= 0 {
		return 0, errors.New("logto management: cleanup response Date header is not positive")
	}
	return cutoff, nil
}
