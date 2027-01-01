package adapters

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"enx-api/account"
	"enx-api/config"

	"github.com/golang-jwt/jwt/v5"
)

const ClerkRegistrationPath = "/api/account/registrations/clerk"

type ClerkRegistration struct {
	scope    account.RegistrationScope
	app      config.OAuthRegistration
	issuer   string
	http     *http.Client
	verifyID func(string, string) (jwt.MapClaims, error)
}

func NewClerkRegistration(cfg *config.Config, client *http.Client, verifyID func(string, string) (jwt.MapClaims, error)) *ClerkRegistration {
	app, oidc := cfg.Account.ClerkRegistration, cfg.EffectiveOIDC()
	issuer, website := httpsURL(oidc.Issuer), httpsURL(app.WebsiteOrigin)
	scope, allowed := registrationWebScope(cfg, oidc.Issuer)
	if verifyID == nil || cfg.AuthProvider != "clerk" || !allowed || issuer == nil || issuer.Path != "" || oidc.Issuer != cfg.Clerk.Issuer ||
		website == nil || website.Path != "" || strings.TrimSpace(app.ClientID) == "" || strings.TrimSpace(app.ClientSecret.Reveal()) == "" ||
		!slices.Contains(oidc.AuthorizedParties, app.WebsiteOrigin) || oidc.Audience == app.ClientID ||
		(len(oidc.AllowedSigningAlgorithms) != 0 && !slices.Contains(oidc.AllowedSigningAlgorithms, jwt.SigningMethodRS256.Alg())) ||
		!slices.Contains([]string{"", "azp"}, oidc.AuthorizedPartyClaim) || !slices.Contains([]string{"", "sub"}, oidc.SubjectClaim) {
		return nil
	}
	return &ClerkRegistration{scope: scope, app: app, issuer: oidc.Issuer, http: registrationHTTPClient(client), verifyID: verifyID}
}

func (a *ClerkRegistration) WebsiteOrigin() string { return a.app.WebsiteOrigin }

func (a *ClerkRegistration) redirectURI() string {
	return a.WebsiteOrigin() + ClerkRegistrationPath + "/callback"
}

func (a *ClerkRegistration) Start(ctx context.Context, registrations *account.Registrations, start account.RegistrationStart) (string, error) {
	return startOAuthRegistration(ctx, registrations, start, a.app.ClientID, "", a.redirectURI(), a.issuer+"/oauth/authorize")
}

func (a *ClerkRegistration) Return(ctx context.Context, registrations *account.Registrations, id, correlation string) (account.RegistrationAttempt, error) {
	attempt, err := registrations.OAuthReturn(ctx, id, correlation, a.scope)
	if err != nil || attempt.OAuth.ClientID != a.app.ClientID || attempt.OAuth.RedirectURI != a.redirectURI() {
		return account.RegistrationAttempt{}, account.ErrRegistrationInvalid
	}
	return attempt, nil
}

func (a *ClerkRegistration) Complete(ctx context.Context, registrations *account.Registrations, id, correlation, state, code string) (string, error) {
	attempt, err := a.Return(ctx, registrations, id, correlation)
	if err != nil || attempt.OAuth.State != state || code == "" {
		return "", account.ErrRegistrationInvalid
	}
	tokens, err := exchangeRegistrationCode(ctx, a.http, a.issuer+"/oauth/token", a.app.ClientSecret, attempt.OAuth, code)
	if err != nil {
		return "", err
	}
	claims, err := a.verifyID(tokens.ID, a.app.ClientID)
	sub, _ := claims.GetSubject()
	email, _ := claims["email"].(string)
	if err != nil || claims["nonce"] != attempt.OAuth.Nonce || strings.TrimSpace(sub) == "" ||
		claims["email_verified"] != true || strings.TrimSpace(email) == "" {
		return "", account.ErrRegistrationInvalid
	}
	name, _ := claims["name"].(string)
	picture, _ := claims["picture"].(string)
	_, err = registrations.Complete(ctx, account.RegistrationBinding{
		Attempt: id, Correlation: correlation, Transaction: state, Scope: a.scope,
	}, account.VerifiedRegistrationIdentity{Subject: sub, Email: email, Name: name, AvatarURL: picture})
	return attempt.ReturnTo, err
}
