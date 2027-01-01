package adapters

import (
	"context"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"enx-api/account"
	"enx-api/config"

	"github.com/MicahParks/keyfunc/v3"
	"github.com/golang-jwt/jwt/v5"
)

const LogtoRegistrationPath = "/api/account/registrations/logto"

type LogtoRegistration struct {
	scope account.RegistrationScope
	oidc  config.OIDC
	app   config.OAuthRegistration
	http  *http.Client
	keys  keyfunc.Keyfunc
}

func NewLogtoRegistration(cfg *config.Config, client *http.Client) *LogtoRegistration {
	app, oidc := cfg.Account.LogtoRegistration, cfg.EffectiveOIDC()
	issuer, resource, website := httpsURL(oidc.Issuer), httpsURL(oidc.Audience), httpsURL(app.WebsiteOrigin)
	if cfg.AuthProvider != "logto" || issuer == nil || !strings.HasSuffix(issuer.Path, "/oidc") ||
		oidc.JWKSURL != oidc.Issuer+"/jwks" || resource == nil || oidc.Audience == app.ClientID ||
		website == nil || website.Path != "" || app.ClientID == "" || strings.TrimSpace(app.ClientSecret.Reveal()) == "" ||
		!slices.Contains(oidc.AuthorizedParties, app.ClientID) || !slices.Contains([]string{"", "sub"}, oidc.SubjectClaim) ||
		oidc.AuthorizedPartyClaim != "client_id" || len(oidc.AllowedSigningAlgorithms) == 0 {
		return nil
	}
	scope, ok := registrationWebScope(cfg, oidc.Issuer)
	if !ok {
		return nil
	}

	outbound := registrationHTTPClient(client)
	keys, err := keyfunc.NewDefaultOverrideCtx(context.Background(), []string{oidc.JWKSURL}, keyfunc.Override{
		Client: outbound, NoErrorReturnFirstHTTPReq: new(bool), RateLimitWaitMax: time.Second,
	})
	if err != nil {
		return nil
	}
	return &LogtoRegistration{scope, oidc, app, outbound, keys}
}

func httpsURL(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.ForceQuery ||
		u.RawQuery != "" || u.Fragment != "" || u.RawPath != "" || strings.Contains(raw, "#") {
		return nil
	}
	return u
}

func (l *LogtoRegistration) WebsiteOrigin() string { return l.app.WebsiteOrigin }

func (l *LogtoRegistration) redirectURI() string {
	return l.app.WebsiteOrigin + LogtoRegistrationPath + "/callback"
}

func (l *LogtoRegistration) Start(ctx context.Context, registrations *account.Registrations, start account.RegistrationStart) (string, error) {
	return startOAuthRegistration(ctx, registrations, start, l.app.ClientID, l.oidc.Audience, l.redirectURI(), l.oidc.Issuer+"/auth")
}

func (l *LogtoRegistration) Return(ctx context.Context, registrations *account.Registrations, id, correlation string) (account.RegistrationAttempt, error) {
	attempt, err := registrations.OAuthReturn(ctx, id, correlation, l.scope)
	flow := attempt.OAuth
	if err != nil || flow.ClientID != l.app.ClientID || flow.Resource != l.oidc.Audience || flow.RedirectURI != l.redirectURI() {
		return account.RegistrationAttempt{}, account.ErrRegistrationInvalid
	}
	return attempt, nil
}

func (l *LogtoRegistration) Complete(ctx context.Context, registrations *account.Registrations, id, correlation, state, code string) error {
	attempt, err := l.Return(ctx, registrations, id, correlation)
	flow := attempt.OAuth
	if err != nil || flow.State != state || code == "" {
		return account.ErrRegistrationInvalid
	}
	identity, err := l.exchange(ctx, flow, code)
	if err != nil {
		return account.ErrRegistrationInvalid
	}
	_, err = registrations.Complete(ctx, account.RegistrationBinding{
		Attempt: id, Correlation: correlation, Transaction: state, Scope: l.scope,
	}, identity)
	return err
}

func (l *LogtoRegistration) exchange(ctx context.Context, flow account.OAuthRegistrationTransaction, code string) (account.VerifiedRegistrationIdentity, error) {
	var identity account.VerifiedRegistrationIdentity
	tokens, err := exchangeRegistrationCode(ctx, l.http, l.oidc.Issuer+"/token", l.app.ClientSecret, flow, code)
	if err != nil {
		return identity, err
	}
	idClaims, err := l.verify(ctx, tokens.ID, flow.ClientID)
	if err != nil || idClaims["nonce"] != flow.Nonce {
		return identity, account.ErrRegistrationInvalid
	}
	accessClaims, err := l.verify(ctx, tokens.Access, flow.Resource)
	idSubject, _ := idClaims.GetSubject()
	accessSubject, _ := accessClaims.GetSubject()
	if err != nil || idSubject == "" || idSubject != accessSubject || accessClaims["client_id"] != flow.ClientID {
		return identity, account.ErrRegistrationInvalid
	}

	identity.Subject = idSubject
	if idClaims["email_verified"] == true {
		identity.Email, _ = idClaims["email"].(string)
	}
	identity.Name, _ = idClaims["name"].(string)
	identity.AvatarURL, _ = idClaims["picture"].(string)
	identity.WeChatUnionID, _ = accessClaims["wechat_unionid"].(string)
	// The deployment may supply this from the transaction's verification record.
	if accessClaims["registration_method"] == "wechat" {
		identity.Method = "wechat"
	}
	return identity, nil
}

func (l *LogtoRegistration) verify(ctx context.Context, raw, audience string) (jwt.MapClaims, error) {
	claims := jwt.MapClaims{}
	_, err := jwt.ParseWithClaims(raw, claims, l.keys.KeyfuncCtx(ctx),
		jwt.WithValidMethods(l.oidc.AllowedSigningAlgorithms), jwt.WithIssuer(l.oidc.Issuer),
		jwt.WithExpirationRequired(), jwt.WithAudience(audience))
	aud, _ := claims.GetAudience()
	if err != nil || len(aud) != 1 {
		return nil, account.ErrRegistrationInvalid
	}
	return claims, nil
}
