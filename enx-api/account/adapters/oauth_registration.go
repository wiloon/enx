package adapters

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"enx-api/account"
	"enx-api/config"
)

func registrationWebScope(cfg *config.Config, issuer string) (account.RegistrationScope, bool) {
	var scope account.RegistrationScope
	for _, allowed := range cfg.Account.RegistrationApps {
		if allowed.Provider == cfg.AuthProvider && allowed.App == "web" {
			if scope != (account.RegistrationScope{}) || allowed.Issuer != issuer || strings.TrimSpace(allowed.Deployment) == "" {
				return scope, false
			}
			scope = account.RegistrationScope(allowed)
		}
	}
	return scope, scope.Provider != ""
}

func startOAuthRegistration(ctx context.Context, registrations *account.Registrations, start account.RegistrationStart, clientID, resource, redirectURI, authorizeURL string) (string, error) {
	flow := account.OAuthRegistrationTransaction{
		State: start.Attempt + "." + rand.Text(), Nonce: rand.Text(), Verifier: rand.Text() + rand.Text(),
		ClientID: clientID, Resource: resource, RedirectURI: redirectURI, Scope: "openid email profile",
	}
	binding := account.RegistrationBinding{Attempt: start.Attempt, Correlation: start.Correlation, Transaction: flow.State, Scope: start.Scope}
	if err := registrations.PrepareOAuth(ctx, binding, flow); err != nil {
		return "", err
	}
	if err := registrations.Bind(ctx, binding); err != nil {
		return "", err
	}
	challenge := sha256.Sum256([]byte(flow.Verifier))
	query := url.Values{
		"client_id": {flow.ClientID}, "redirect_uri": {flow.RedirectURI}, "response_type": {"code"},
		"scope": {flow.Scope}, "state": {flow.State}, "nonce": {flow.Nonce},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])}, "code_challenge_method": {"S256"},
	}
	if resource != "" {
		query.Set("resource", resource)
	}
	return authorizeURL + "?" + query.Encode(), nil
}

func registrationHTTPClient(client *http.Client) *http.Client {
	outbound := http.Client{}
	if client != nil {
		outbound.Transport = client.Transport
	}
	outbound.Timeout = 10 * time.Second
	outbound.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &outbound
}

type registrationTokens struct {
	ID     string `json:"id_token"`
	Access string `json:"access_token"`
}

func exchangeRegistrationCode(ctx context.Context, client *http.Client, endpoint string, secret config.Secret, flow account.OAuthRegistrationTransaction, code string) (registrationTokens, error) {
	form := url.Values{
		"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {flow.RedirectURI},
		"code_verifier": {flow.Verifier},
	}
	if flow.Resource != "" {
		form.Set("resource", flow.Resource)
	}
	var tokens registrationTokens
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return tokens, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.SetBasicAuth(url.QueryEscape(flow.ClientID), url.QueryEscape(secret.Reveal()))
	res, err := client.Do(req)
	if err != nil {
		return tokens, err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&tokens) != nil {
		return tokens, account.ErrRegistrationInvalid
	}
	return tokens, nil
}
