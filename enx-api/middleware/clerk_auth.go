package middleware

import (
	"context"
	"encoding/json"
	"enx-api/account"
	"enx-api/config"
	"enx-api/platform/logger"
	"errors"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/MicahParks/keyfunc/v3"
	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
)

// clerkClockLeeway is how far a Clerk session token's exp/nbf/iat may be off
// before we reject it. Clerk mints session JWTs with a ~60s TTL and clerk-js
// refreshes them on a timer; that timer is frozen while an MV3 service worker
// (the extension) is suspended, so a just-woken worker can present a token
// that's a few seconds past exp by our clock. A minute of leeway absorbs that
// plus ordinary host clock drift (homelab pods have no tight NTP guarantee)
// without accepting a token more than roughly one extra lifetime stale.
const clerkClockLeeway = 60 * time.Second

// ClerkConfig holds Clerk session-token validation settings.
type ClerkConfig struct {
	RequireAuthorizedParty bool
	UseWeChatUnionID       bool
	// Issuer is the Clerk Frontend API origin, e.g. https://enx.clerk.accounts.dev
	// or a custom domain like https://clerk.catseye.example. It is also the `iss`
	// claim value Clerk stamps on every session token.
	Issuer string
	// AuthorizedParties is the allow-list checked against the token's `azp` claim
	// (the origin the token was minted for): the enx-ui domain and the extension id.
	AuthorizedParties []string
	// JWKSURL is the deployment's configured key endpoint. The Clerk default
	// is derived from the issuer as `<issuer>/.well-known/jwks.json`.
	JWKSURL string

	// The fields below generalise the verifier beyond Clerk (ADR-036); a zero
	// value is the Clerk behaviour.

	// Audience, when set, must be present in the token's aud claim.
	Audience string
	// AuthorizedPartyClaim names the claim AuthorizedParties applies to
	// (default azp).
	AuthorizedPartyClaim string
	// AllowedSigningAlgorithms are the accepted JWT algorithms (default RS256).
	AllowedSigningAlgorithms []string
	// SubjectClaim, EmailClaim, NameClaim and ImageURLClaim name the profile
	// claims (defaults sub, email, name, image_url).
	SubjectClaim, EmailClaim, NameClaim, ImageURLClaim string
	// ReadTokenIssuedAt supplies the exact issued-at second for token revocation.
	ReadTokenIssuedAt bool
}

// ClerkConfigFrom maps the resolved oidc.* config (Config.EffectiveOIDC) onto
// ClerkConfig.
func ClerkConfigFrom(o config.OIDC) ClerkConfig {
	return ClerkConfig{
		RequireAuthorizedParty:   o.RequireAuthorizedParty,
		UseWeChatUnionID:         o.UseWeChatUnionID,
		Issuer:                   o.Issuer,
		AuthorizedParties:        o.AuthorizedParties,
		JWKSURL:                  o.JWKSURL,
		Audience:                 o.Audience,
		AuthorizedPartyClaim:     o.AuthorizedPartyClaim,
		AllowedSigningAlgorithms: o.AllowedSigningAlgorithms,
		SubjectClaim:             o.SubjectClaim,
		EmailClaim:               o.EmailClaim,
		NameClaim:                o.NameClaim,
		ImageURLClaim:            o.ImageURLClaim,
	}
}

// orDefault is s, or def when s is empty.
func orDefault(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

func (cfg ClerkConfig) signingAlgorithms() []string {
	if len(cfg.AllowedSigningAlgorithms) == 0 {
		return []string{"RS256"}
	}
	return cfg.AllowedSigningAlgorithms
}

func (cfg ClerkConfig) jwksURL() string {
	if cfg.JWKSURL != "" {
		return cfg.JWKSURL
	}
	return strings.TrimRight(cfg.Issuer, "/") + "/.well-known/jwks.json"
}

func (cfg ClerkConfig) valid() bool {
	return cfg.Issuer != "" && len(cfg.AuthorizedParties) > 0
}

type ClerkVerifier struct {
	cfg  ClerkConfig
	jwks keyfunc.Keyfunc
}

// NewClerkVerifier initializes the shared token verifier for this deployment.
func NewClerkVerifier(cfg ClerkConfig) *ClerkVerifier {
	if !cfg.valid() {
		logger.Errorf("ClerkAuth: incomplete config (issuer=%q parties=%d)", cfg.Issuer, len(cfg.AuthorizedParties))
		return nil
	}
	jwks, err := keyfunc.NewDefault([]string{cfg.jwksURL()})
	if err != nil {
		logger.Errorf("ClerkAuth: JWKS init failed: %v", err)
		return nil
	}
	return &ClerkVerifier{cfg: cfg, jwks: jwks}
}

func (v *ClerkVerifier) parse(raw string, audience string, opts ...jwt.ParserOption) (jwt.MapClaims, *jwt.Token, *jwt.Parser, error) {
	opts = append(opts, jwt.WithValidMethods(v.cfg.signingAlgorithms()), jwt.WithIssuer(v.cfg.Issuer))
	if audience != "" {
		opts = append(opts, jwt.WithAudience(audience))
	}
	claims := jwt.MapClaims{}
	parser := jwt.NewParser(opts...)
	token, err := parser.ParseWithClaims(raw, claims, v.jwks.Keyfunc)
	return claims, token, parser, err
}

func bearerToken(header string) (string, bool) {
	raw, ok := strings.CutPrefix(header, "Bearer ")
	return strings.TrimSpace(raw), ok
}

// WebsiteSubject verifies a current session for the registration website without provisioning.
func (v *ClerkVerifier) WebsiteSubject(header, website string) string {
	raw, ok := bearerToken(header)
	if !ok {
		return ""
	}
	claims, _, _, err := v.parse(raw, v.cfg.Audience, jwt.WithExpirationRequired())
	if err != nil || claims["azp"] != website || !v.authorizedPartyAllowed(claims) {
		return ""
	}
	sub, _ := claims.GetSubject()
	return sub
}

// RegistrationIDClaims verifies the ID token for the OAuth client audience.
func (v *ClerkVerifier) RegistrationIDClaims(raw, clientID string) (jwt.MapClaims, error) {
	claims, _, _, err := v.parse(raw, clientID, jwt.WithExpirationRequired())
	audience, _ := claims.GetAudience()
	if err != nil || len(audience) != 1 {
		return nil, account.ErrRegistrationInvalid
	}
	return claims, nil
}

// AuthObserver records how a Clerk token check ended and how long it took:
// metrics.Metrics in production (ADR-040).
type AuthObserver interface {
	ObserveAuth(outcome string, elapsed time.Duration)
}

// Auth outcomes reported to AuthObserver.
const (
	authOK                = "ok"
	authMissingToken      = "missing_token"
	authExpired           = "expired"
	authInvalid           = "invalid"
	authUnauthorizedParty = "unauthorized_party"
	authTokenRevoked      = "token_revoked"
	authProvisionError    = "provision_error"
	authUnavailable       = "unavailable"
	authDisabled          = "account_disabled"
	authAccountMissing    = "account_missing"
	authEmailRequired     = "email_required"
	authIdentityRequired  = "wechat_identity_required"
)

// AuthRejectedKey is the gin context key ClerkAuth sets to the outcome of a
// rejected token, and RejectedAZPKey to the token's azp when that origin is
// not authorized; RequestLog puts both on the request line, so a 401 says
// why without debug logging.
const (
	AuthRejectedKey = "enx.auth_rejected"
	RejectedAZPKey  = "enx.rejected_azp"
)

// SignInFunc finds or provisions the local user of a verified token
// (account.SignInService.SignIn in production).
type SignInFunc func(ctx context.Context, authSubject string, p account.AuthProfile) (account.User, error)

// ClerkAuth validates Clerk session-token JWTs and provisions local users
// through signIn. obs, when not nil, hears how every check ended.
func ClerkAuth(cfg ClerkConfig, signIn SignInFunc, obs AuthObserver) gin.HandlerFunc {
	return NewClerkVerifier(cfg).Auth(signIn, obs)
}

func (v *ClerkVerifier) Auth(signIn SignInFunc, obs AuthObserver) gin.HandlerFunc {
	observe := func(outcome string, start time.Time) {
		if obs != nil {
			obs.ObserveAuth(outcome, time.Since(start))
		}
	}
	unavailable := func(c *gin.Context) {
		observe(authUnavailable, time.Now())
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "auth service unavailable"})
		c.Abort()
	}

	if v == nil {
		return unavailable
	}
	cfg := v.cfg

	return func(c *gin.Context) {
		if c.Request.Method == http.MethodOptions {
			c.Next()
			return
		}
		start := time.Now()
		reject := func(outcome, msg string) {
			observe(outcome, start)
			c.Set(AuthRejectedKey, outcome)
			c.JSON(http.StatusUnauthorized, gin.H{"error": msg})
			c.Abort()
		}

		raw, ok := bearerToken(c.GetHeader("Authorization"))
		if !ok {
			reject(authMissingToken, "missing authorization header")
			return
		}
		claims, token, parser, err := v.parse(raw, cfg.Audience, jwt.WithLeeway(clerkClockLeeway))
		if err != nil || !token.Valid {
			if err != nil {
				logger.Debugf("ClerkAuth: parse failed: %v", err)
				if strings.Contains(err.Error(), "expired") {
					reject(authExpired, "token expired")
					return
				}
			}
			reject(authInvalid, "invalid token")
			return
		}

		if !v.authorizedPartyAllowed(claims) {
			c.Set(RejectedAZPKey, claims[orDefault(cfg.AuthorizedPartyClaim, "azp")])
			reject(authUnauthorizedParty, "invalid token")
			return
		}

		sub, _ := claims[orDefault(cfg.SubjectClaim, "sub")].(string)
		if sub == "" {
			reject(authInvalid, "invalid token")
			return
		}

		email, _ := claims[orDefault(cfg.EmailClaim, "email")].(string)
		name, _ := claims[orDefault(cfg.NameClaim, "name")].(string)
		imageURL, _ := claims[orDefault(cfg.ImageURLClaim, "image_url")].(string)

		profile := account.AuthProfile{Email: email, Name: name, ImageURL: imageURL}
		if cfg.UseWeChatUnionID {
			profile.WeChatUnionID, _ = claims["wechat_unionid"].(string)
		}
		if _, numeric := claims["iat"].(float64); cfg.ReadTokenIssuedAt && numeric {
			if iat, ok := verifiedIssuedAtUnix(parser, token); ok {
				profile.TokenIssuedAt = &iat
			}
		}
		user, err := signIn(c.Request.Context(), sub, profile)
		if errors.Is(err, account.ErrTokenRevoked) {
			reject(authTokenRevoked, "token revoked")
			return
		}
		forbid := func(outcome, code, message string) {
			observe(outcome, start)
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"success": false,
				"code":    code,
				"message": message,
			})
		}
		if errors.Is(err, account.ErrIdentityDenied) {
			forbid(authDisabled, "account_disabled", "This account has been disabled.")
			return
		}
		if errors.Is(err, account.ErrWeChatIdentityRequired) {
			forbid(authIdentityRequired, "wechat_identity_required", "A verified WeChat identity is required.")
			return
		}
		if errors.Is(err, account.ErrAccountMissing) {
			observe(authAccountMissing, start)
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"success": false,
				"code":    "account_missing",
				"message": "Create an ENX account before signing in.",
			})
			return
		}
		if errors.Is(err, account.ErrNoEmail) {
			// ADR-015 2026-10-20 note §3: the email claim is missing or
			// broken. 403, not 401: both clients read 401 as an expired
			// session and would never show this message.
			logger.Errorf("ClerkAuth: no email claim for new user auth_subject=%s; check the session token's email claim", sub)
			observe(authEmailRequired, start)
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"code":    "email_required",
				"message": "Your account has no email address. Please contact support.",
			})
			c.Abort()
			return
		}
		if err != nil {
			logger.Errorf("ClerkAuth: provision user auth_subject=%s: %v", sub, err)
			observe(authProvisionError, start)
			if errors.Is(err, account.ErrSubjectLookup) {
				c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{
					"success": false,
					"code":    "internal_error",
					"message": "Could not resolve your account. Try again.",
				})
			} else {
				c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": "internal server error"})
			}
			return
		}

		c.Set("auth_subject", sub)
		c.Set("user_id", user.ID)
		// ADR-062 Decision 5: Clerk bans a disabled account, but a token
		// minted before the ban (or a failed ban) still reaches us.
		if user.Status == account.StatusDisabled {
			observe(authDisabled, start)
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"code":    "account_disabled",
				"message": "This account has been disabled.",
			})
			c.Abort()
			return
		}

		observe(authOK, start)
		c.Next()
	}
}

// authorizedPartyAllowed follows Clerk's documented manual-verification pattern:
// the `azp` claim is validated only when present. Clerk stamps it with the
// origin the token was minted for; it can be absent for flows with no Origin
// header. An absent azp is allowed; a present-but-unknown azp is rejected.
func (v *ClerkVerifier) authorizedPartyAllowed(claims jwt.MapClaims) bool {
	azp, _ := claims[orDefault(v.cfg.AuthorizedPartyClaim, "azp")].(string)
	if azp == "" {
		return !v.cfg.RequireAuthorizedParty
	}
	return contains(v.cfg.AuthorizedParties, azp)
}

func contains(list []string, s string) bool {
	for _, item := range list {
		if item == s {
			return true
		}
	}
	return false
}

// verifiedIssuedAtUnix reads a numeric iat from an already validated token.
// The default parser rounds JSON numbers to float64, which can move iat
// across the cutoff. Read its original digits before flooring it.
func verifiedIssuedAtUnix(parser *jwt.Parser, token *jwt.Token) (int64, bool) {
	payload, err := parser.DecodeSegment(strings.SplitN(token.Raw, ".", 3)[1])
	if err != nil {
		return 0, false
	}
	var rawClaims map[string]json.RawMessage
	if err := json.Unmarshal(payload, &rawClaims); err != nil {
		return 0, false
	}
	return floorJSONNumberUnix(json.Number(rawClaims["iat"]))
}

func floorJSONNumberUnix(n json.Number) (int64, bool) {
	if i, err := n.Int64(); err == nil {
		return i, true
	}
	r, ok := new(big.Rat).SetString(string(n))
	if !ok {
		return 0, false
	}
	q := new(big.Int).Div(r.Num(), r.Denom())
	if !q.IsInt64() {
		return 0, false
	}
	return q.Int64(), true
}
