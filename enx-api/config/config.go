// Package config reads enx-api's configuration once, at startup, into a typed
// Config (issue #45). It is the only package that talks to koanf (issue #46,
// ADR-065): everything else receives the sub-struct it needs through its
// constructor.
//
// Sources, lowest precedence first: defaults(), an optional TOML file, then
// the environment variables in envBindings. Production and
// homelab ship no config file, so an env var that is not bound here can never
// reach the app -- TestEveryFieldHasAnEnvVar guards against that.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/go-viper/mapstructure/v2"
	"github.com/joho/godotenv"
	"github.com/knadh/koanf/parsers/toml/v2"
	"github.com/knadh/koanf/providers/confmap"
	"github.com/knadh/koanf/v2"
)

type Config struct {
	AuthProvider      string            `mapstructure:"auth-provider"`
	Enx               Enx               `mapstructure:"enx"`
	DB                DB                `mapstructure:"db"`
	Log               Log               `mapstructure:"log"`
	Metrics           Metrics           `mapstructure:"metrics"`
	Ecdict            Ecdict            `mapstructure:"ecdict"`
	Wiktionary        Wiktionary        `mapstructure:"wiktionary"`
	Pronunciation     Pronunciation     `mapstructure:"pronunciation"`
	Resend            Resend            `mapstructure:"resend"`
	Beta              Beta              `mapstructure:"beta"`
	App               App               `mapstructure:"app"`
	Clerk             Clerk             `mapstructure:"clerk"`
	OIDC              OIDC              `mapstructure:"oidc"`
	LogtoManagement   LogtoManagement   `mapstructure:"logto-management"`
	Admin             Admin             `mapstructure:"admin"`
	Account           Account           `mapstructure:"account"`
	SentenceTranslate SentenceTranslate `mapstructure:"sentence-translate"`

	Stripe    Stripe    `mapstructure:"stripe"`
	AIWord    AIWord    `mapstructure:"ai-word"`
	Credits   Credits   `mapstructure:"credits"`
	RateLimit RateLimit `mapstructure:"rate-limit"`
	Feedback  Feedback  `mapstructure:"feedback"`
	Review    Review    `mapstructure:"review"`
	// AnonymousLookup is click-to-lookup without an account (ADR-095).
	AnonymousLookup AnonymousLookup `mapstructure:"anonymous-lookup"`
	Stats           Stats           `mapstructure:"stats"`
	User            User            `mapstructure:"user"`
	Ops             Ops             `mapstructure:"ops"`

	PinnedSentencesEnabled  bool `mapstructure:"pinned-sentences-enabled"`
	ReadingPositionsEnabled bool `mapstructure:"reading-positions-enabled"`

	// File is the config file that was read, "" when none was.
	File string `mapstructure:"-"`
}

// Secret is a config value that must not reach a log: an API key or a
// signing secret. Printing it (%v, %+v, %#v, %s) or encoding it (JSON, zap)
// shows "[redacted]" when set and "" when empty, so dumping a Config is safe.
// Reveal returns the value itself, for the one place that sends it.
type Secret string

const redacted = "[redacted]"

func (s Secret) Reveal() string { return string(s) }

func (s Secret) String() string {
	if s == "" {
		return ""
	}
	return redacted
}

func (s Secret) GoString() string { return `config.Secret("` + s.String() + `")` }

func (s Secret) MarshalText() ([]byte, error) { return []byte(s.String()), nil }

type Enx struct {
	Port    int  `mapstructure:"port"`
	DevMode bool `mapstructure:"dev-mode"`
}

type DB struct {
	Path string `mapstructure:"path"`
}

type Log struct {
	Level string `mapstructure:"level"`
}

type Metrics struct {
	Addr string `mapstructure:"addr"`
}

// Wiktionary is the read-only Wiktionary file English-English lookups read
// (ADR-131). An empty DBPath leaves English-English unavailable.
type Wiktionary struct {
	DBPath string `mapstructure:"db_path"`
}

type Pronunciation struct {
	DBPath string `mapstructure:"db_path"`
}

type Ecdict struct {
	DBPath   string `mapstructure:"db_path"`
	Sampling bool   `mapstructure:"sampling"`
}

type Resend struct {
	APIKey  Secret `mapstructure:"api-key"`
	From    string `mapstructure:"from"`
	AdminTo string `mapstructure:"admin-to"`
	// ReplyTo is the Reply-To of the welcome email: the support address.
	ReplyTo string `mapstructure:"reply-to"`
}

// Beta is the closed-beta welcome email's settings (ADR-115).
type Beta struct {
	// WelcomeEmailEnabled turns the welcome email on. Only the global
	// deployment sets it: ADR-035 Decision 2 keeps the China edition's user
	// data away from Resend.
	WelcomeEmailEnabled bool `mapstructure:"welcome-email-enabled"`
	// TelegramGroupURL is the tester group link; "" leaves the line out.
	TelegramGroupURL string `mapstructure:"telegram-group-url"`
}

type App struct {
	FrontendBaseURL string `mapstructure:"frontend-base-url"`
}

type Clerk struct {
	Issuer            string   `mapstructure:"issuer"`
	AuthorizedParties []string `mapstructure:"authorized-parties"`
	JWKSURL           string   `mapstructure:"jwks-url"`
	// SecretKey is the Clerk Backend API key (ADR-062 Decision 8), used only
	// to delete, ban, unban and sign out users. Empty leaves those actions
	// off (503); everything else works without it. A production issuer
	// requires it (Validate).
	SecretKey Secret `mapstructure:"secret-key"`
}

// OIDC is the access-token verifier (ADR-036). Load resolves it: an unset
// issuer, JWKS URL or party list takes the Clerk value in Clerk mode.
// Logto requires its own verifier settings.
type OIDC struct {
	RequireAuthorizedParty bool   `mapstructure:"-"`
	UseWeChatUnionID       bool   `mapstructure:"-"`
	Issuer                 string `mapstructure:"issuer"`
	JWKSURL                string `mapstructure:"jwks-url"`
	// Audience, when set, must be present in the token's aud claim.
	Audience string `mapstructure:"audience"`
	// AuthorizedParties is checked against AuthorizedPartyClaim; it does not
	// affect CORS, which keeps using clerk.authorized-parties.
	AuthorizedParties        []string `mapstructure:"authorized-parties"`
	AuthorizedPartyClaim     string   `mapstructure:"authorized-party-claim"`
	AllowedSigningAlgorithms []string `mapstructure:"allowed-signing-algorithms"`
	SubjectClaim             string   `mapstructure:"subject-claim"`
	EmailClaim               string   `mapstructure:"email-claim"`
	NameClaim                string   `mapstructure:"name-claim"`
	ImageURLClaim            string   `mapstructure:"image-url-claim"`
}

// EffectiveOIDC resolves the verifier for the selected provider. In Clerk mode
// it fills unset fields from Clerk settings.
// A JWKS URL is derived only for the Clerk issuer: any other issuer must
// configure its own (validate).
func (c *Config) EffectiveOIDC() OIDC {
	o := c.OIDC
	if c.AuthProvider == "logto" {
		o.RequireAuthorizedParty = true
		o.UseWeChatUnionID = c.UsesWeChatTrialIdentity()
		return o
	}
	if o.Issuer == "" {
		o.Issuer = c.Clerk.Issuer
	}
	if o.JWKSURL == "" && o.Issuer != "" && o.Issuer == c.Clerk.Issuer {
		o.JWKSURL = c.Clerk.JWKSURL
		if o.JWKSURL == "" {
			o.JWKSURL = strings.TrimRight(o.Issuer, "/") + "/.well-known/jwks.json"
		}
	}
	if len(o.AuthorizedParties) == 0 {
		o.AuthorizedParties = c.Clerk.AuthorizedParties
	}
	return o
}

// supportedSigningAlgorithms are the asymmetric algorithms the JWT and JWKS
// verifier handles. HS* and none are never acceptable for a JWKS verifier.
var supportedSigningAlgorithms = map[string]bool{
	"RS256": true, "RS384": true, "RS512": true,
	"PS256": true, "PS384": true, "PS512": true,
	"ES256": true, "ES384": true, "ES512": true,
}

func (o OIDC) validate() []error {
	var errs []error
	if o.Issuer != "" && o.JWKSURL == "" {
		errs = append(errs, errors.New("config: oidc.jwks-url (OIDC_JWKS_URL) is required for an independently configured issuer"))
	}
	if len(o.AllowedSigningAlgorithms) == 0 {
		errs = append(errs, errors.New("config: oidc.allowed-signing-algorithms must not be empty"))
	}
	for _, alg := range o.AllowedSigningAlgorithms {
		if !supportedSigningAlgorithms[alg] {
			errs = append(errs, fmt.Errorf("config: oidc.allowed-signing-algorithms has %q; want an asymmetric RS*, PS* or ES* algorithm", alg))
		}
	}
	for key, claim := range map[string]string{
		"authorized-party-claim": o.AuthorizedPartyClaim,
		"subject-claim":          o.SubjectClaim,
		"email-claim":            o.EmailClaim,
		"name-claim":             o.NameClaim,
		"image-url-claim":        o.ImageURLClaim,
	} {
		if strings.TrimSpace(claim) == "" {
			errs = append(errs, fmt.Errorf("config: oidc.%s must not be empty", key))
		}
	}
	return errs
}

// clerkDevDomain hosts every Clerk development instance; a production
// instance is served from its own domain (https://clerk.<site domain>).
const clerkDevDomain = "clerk.accounts.dev"

// issuerHostname is the issuer's lower-cased hostname without a port, ""
// when the issuer is empty or has none (no scheme, unparseable).
func (c Clerk) issuerHostname() string {
	u, err := url.Parse(c.Issuer)
	if err != nil {
		return ""
	}
	return strings.ToLower(u.Hostname())
}

// IsProductionInstance reports whether the issuer is a Clerk production
// instance: a hostname outside clerk.accounts.dev. An empty or malformed
// issuer is not production.
func (c Clerk) IsProductionInstance() bool {
	return isProductionHost(c.issuerHostname())
}

// isProductionHost reports whether an issuer hostname, as issuerHostname
// returns it, belongs to a Clerk production instance.
func isProductionHost(host string) bool {
	return host != "" && host != clerkDevDomain && !strings.HasSuffix(host, "."+clerkDevDomain)
}

// validate checks the issuer is a URL and the secret key matches the
// issuer's instance type. Messages never include the key.
func (c Clerk) validate() []error {
	var errs []error
	host := c.issuerHostname()
	if c.Issuer != "" && host == "" {
		errs = append(errs, fmt.Errorf("config: clerk.issuer %q has no hostname; want a URL such as https://clerk.example.com", c.Issuer))
	}

	key := c.SecretKey.Reveal()
	const live, test = "sk_live_", "sk_test_"
	production := isProductionHost(host)
	switch {
	case key == "":
		if production {
			errs = append(errs, errors.New("config: clerk.secret-key (CLERK_SECRET_KEY) is required with a production clerk.issuer"))
		}
	case strings.TrimSpace(key) != key:
		errs = append(errs, errors.New("config: clerk.secret-key has leading or trailing whitespace"))
	case !strings.HasPrefix(key, live) && !strings.HasPrefix(key, test):
		errs = append(errs, errors.New("config: clerk.secret-key does not start with sk_live_ or sk_test_"))
	case key == live || key == test:
		errs = append(errs, errors.New("config: clerk.secret-key has nothing after its prefix"))
	case host == "":
		// No issuer to take an instance type from.
	case production && !strings.HasPrefix(key, live):
		errs = append(errs, errors.New("config: clerk.secret-key is an sk_test_ key but clerk.issuer is a production instance; want sk_live_"))
	case !production && !strings.HasPrefix(key, test):
		errs = append(errs, errors.New("config: clerk.secret-key is an sk_live_ key but clerk.issuer is a development instance; want sk_test_"))
	}
	return errs
}

// LogtoManagement configures server-only Logto Management API access for the
// tenant of the configured OIDC issuer. All three fields must be set together
// (or all left unset).
type LogtoManagement struct {
	ClientID     string `mapstructure:"client-id"`
	ClientSecret Secret `mapstructure:"client-secret"`
	Resource     string `mapstructure:"resource"`
}

// Enabled reports whether any Logto Management API setting is set.
func (m LogtoManagement) Enabled() bool {
	return m.ClientID != "" || m.ClientSecret != "" || m.Resource != ""
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// ResolveLogtoManagementEndpoints validates a Logto OIDC issuer URL and derives
// the token and Management API base URLs from the parsed URL. Production
// deployments require HTTPS; HTTP is permitted only on loopback hosts when
// allowLoopbackHTTP is true (local development).
func ResolveLogtoManagementEndpoints(issuer string, allowLoopbackHTTP bool) (tokenURL, apiBaseURL string, err error) {
	if strings.TrimSpace(issuer) != issuer {
		return "", "", errors.New("issuer must not have leading or trailing whitespace")
	}
	if strings.ContainsAny(issuer, "?#") {
		return "", "", errors.New("issuer must not contain a query or fragment")
	}
	u, err := url.Parse(issuer)
	if err != nil || u.Hostname() == "" || u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
		return "", "", errors.New("issuer must be an absolute URL without credentials, query or fragment")
	}
	switch u.Scheme {
	case "https":
	case "http":
		if !allowLoopbackHTTP || !isLoopbackHost(u.Hostname()) {
			return "", "", errors.New("issuer must use https (http is allowed only on loopback hosts in dev mode)")
		}
	default:
		return "", "", errors.New("issuer must use https")
	}
	trimmedPath := strings.TrimRight(u.Path, "/")
	if !strings.HasSuffix(trimmedPath, "/oidc") {
		return "", "", errors.New("issuer path must end in /oidc")
	}
	tokenU := *u
	tokenU.Path = trimmedPath + "/token"
	tokenU.RawPath = ""
	apiU := *u
	apiU.Path = strings.TrimSuffix(trimmedPath, "/oidc") + "/api"
	apiU.RawPath = ""
	return tokenU.String(), apiU.String(), nil
}

func (c *Config) validateLogtoManagement() []error {
	m := c.LogtoManagement
	if !m.Enabled() {
		return nil
	}
	var errs []error
	if c.AuthProvider != "logto" {
		errs = append(errs, errors.New("config: LOGTO_MANAGEMENT_* requires AUTH_PROVIDER=logto"))
	}
	if strings.TrimSpace(m.ClientID) == "" {
		errs = append(errs, errors.New("config: LOGTO_MANAGEMENT_CLIENT_ID is required when Logto management is configured"))
	} else if strings.TrimSpace(m.ClientID) != m.ClientID {
		errs = append(errs, errors.New("config: LOGTO_MANAGEMENT_CLIENT_ID must not have leading or trailing whitespace"))
	}
	secret := m.ClientSecret.Reveal()
	if strings.TrimSpace(secret) == "" {
		errs = append(errs, errors.New("config: LOGTO_MANAGEMENT_CLIENT_SECRET is required when Logto management is configured"))
	} else if strings.TrimSpace(secret) != secret {
		errs = append(errs, errors.New("config: LOGTO_MANAGEMENT_CLIENT_SECRET must not have leading or trailing whitespace"))
	}
	if strings.TrimSpace(m.Resource) == "" {
		errs = append(errs, errors.New("config: LOGTO_MANAGEMENT_RESOURCE is required when Logto management is configured"))
	} else if strings.TrimSpace(m.Resource) != m.Resource {
		errs = append(errs, errors.New("config: LOGTO_MANAGEMENT_RESOURCE must not have leading or trailing whitespace"))
	} else {
		u, err := url.Parse(m.Resource)
		if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") ||
			u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(m.Resource, "?#") {
			errs = append(errs, errors.New("config: LOGTO_MANAGEMENT_RESOURCE must be an absolute HTTP(S) URL"))
		}
	}
	if strings.TrimSpace(c.Account.EmailHMACKey.Reveal()) == "" {
		errs = append(errs, errors.New("config: ACCOUNT_EMAIL_HMAC_KEY is required when Logto management is configured"))
	}
	if c.OIDC.SubjectClaim != "sub" {
		errs = append(errs, errors.New("config: OIDC_SUBJECT_CLAIM must be sub when Logto management is configured"))
	}
	if _, _, err := ResolveLogtoManagementEndpoints(c.OIDC.Issuer, c.Enx.DevMode); err != nil {
		errs = append(errs, fmt.Errorf("config: OIDC_ISSUER is invalid for Logto management: %w", err))
	}
	return errs
}

// Account configures account lifecycle and provisioning.
type Account struct {
	// EmailHMACKey keys the HMAC of trial identities. Back it up and keep
	// it stable for the lifetime of the grant records.
	EmailHMACKey        Secret            `mapstructure:"email-hmac-key"`
	TrialIdentityMode   string            `mapstructure:"trial-identity-mode"`
	WelcomeEmailEnabled bool              `mapstructure:"welcome-email-enabled"`
	RegistrationApps    []RegistrationApp `mapstructure:"registration-apps"`
	ProvisioningMode    string            `mapstructure:"provisioning-mode"`
	LogtoRegistration   OAuthRegistration `mapstructure:"logto-registration"`
	ClerkRegistration   OAuthRegistration `mapstructure:"clerk-registration"`
}

type OAuthRegistration struct {
	WebsiteOrigin string `mapstructure:"website-origin"`
	ClientID      string `mapstructure:"client-id"`
	ClientSecret  Secret `mapstructure:"client-secret"`
}

type RegistrationApp struct {
	Provider, Issuer, App, Deployment string
}

const (
	ProvisioningLegacy       = "legacy"
	ProvisioningExplicitOnly = "explicit-only"
)

// UsesWeChatTrialIdentity selects the trial identity namespace for this deployment.
func (c *Config) UsesWeChatTrialIdentity() bool {
	return c.AuthProvider == "logto" && c.Account.TrialIdentityMode != "development-email"
}

func (c *Config) validateTrialIdentityMode() error {
	switch c.Account.TrialIdentityMode {
	case "":
	case "email":
		if c.AuthProvider != "clerk" {
			return errors.New("config: account.trial-identity-mode email requires Clerk")
		}
	case "wechat":
		if c.AuthProvider != "logto" {
			return errors.New("config: account.trial-identity-mode wechat requires Logto")
		}
	case "development-email":
		if c.AuthProvider != "logto" || !c.Enx.DevMode {
			return errors.New("config: account.trial-identity-mode development-email requires Logto and ENX_DEV_MODE")
		}
	default:
		return errors.New("config: account.trial-identity-mode must be email, wechat or development-email")
	}
	if c.UsesWeChatTrialIdentity() && strings.TrimSpace(c.Account.EmailHMACKey.Reveal()) == "" {
		return errors.New("config: ACCOUNT_EMAIL_HMAC_KEY is required for WeChat trial identities")
	}
	return nil
}

// Admin is the admin allowlist of external auth subjects (ADR-036). Load
// resolves it from ADMIN_AUTH_SUBJECTS, then admin.auth-subjects.
type Admin struct {
	AuthSubjects []string `mapstructure:"auth-subjects"`
}

// nonBlank trims every entry and drops the empty ones.
func nonBlank(in []string) []string {
	var out []string
	for _, s := range in {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

// resolveAdmin takes ADMIN_AUTH_SUBJECTS when it is not blank, else
// admin.auth-subjects. fileAdmin contains the admin keys before the
// environment was merged.
func (c *Config) resolveAdmin(fileAdmin *koanf.Koanf) error {
	if subjects := strings.Fields(os.Getenv("ADMIN_AUTH_SUBJECTS")); len(subjects) > 0 {
		c.Admin.AuthSubjects = subjects
		return nil
	}

	admin, err := decode[Admin](fileAdmin)
	if err != nil {
		return err
	}
	c.Admin.AuthSubjects = nonBlank(admin.AuthSubjects)
	return nil
}

// Ops is the operator-facing endpoints outside Clerk (ADR-058 Decision 4).
type Ops struct {
	// StatsToken is the bearer token Grafana presents to
	// GET /api/ops/user-stats/daily. Empty turns the endpoint off (404).
	StatsToken Secret `mapstructure:"stats-token"`
}

type SentenceTranslate struct {
	Provider       string           `mapstructure:"provider"`
	RequestTimeout time.Duration    `mapstructure:"request-timeout"`
	Kimi           OpenAICompatible `mapstructure:"kimi"`
	MiniMax        MiniMax          `mapstructure:"minimax"`
	Bedrock        Bedrock          `mapstructure:"bedrock"`
	DeepSeek       OpenAICompatible `mapstructure:"deepseek"`
	Gemini         OpenAICompatible `mapstructure:"gemini"`
	OpenRouter     OpenAICompatible `mapstructure:"openrouter"`
}

// OpenAICompatible is the shape shared by kimi, deepseek, gemini and
// openrouter. RephraseModel empty means "use Model".
type OpenAICompatible struct {
	APIKey        Secret `mapstructure:"api-key"`
	BaseURL       string `mapstructure:"base-url"`
	Model         string `mapstructure:"model"`
	RephraseModel string `mapstructure:"rephrase-model"`
}

type MiniMax struct {
	APIKey  Secret `mapstructure:"api-key"`
	BaseURL string `mapstructure:"base-url"`
	Model   string `mapstructure:"model"`
	GroupID string `mapstructure:"group-id"`
}

type Bedrock struct {
	Region  string `mapstructure:"region"`
	ModelID string `mapstructure:"model-id"`
}

type Stripe struct {
	// APIBaseURL overrides the Stripe SDK endpoint; empty uses Stripe.
	APIBaseURL    string `mapstructure:"api-base-url"`
	SecretKey     Secret `mapstructure:"secret-key"`
	WebhookSecret Secret `mapstructure:"webhook-secret"`
	// PortalConfigurationID optionally overrides Stripe's default Portal
	// configuration, the plan-change one. Either choice is checked against
	// ADR-067's plan-change policy before every session.
	PortalConfigurationID string `mapstructure:"portal-configuration-id"`
	// PortalRestrictedConfigurationID optionally overrides the configuration
	// tagged enx_portal=restricted, used for blocked users' sessions (plan
	// switching off, ADR-067).
	PortalRestrictedConfigurationID string        `mapstructure:"portal-restricted-configuration-id"`
	Price                           StripePrice   `mapstructure:"price"`
	Credits                         StripeCredits `mapstructure:"credits"`
	Costs                           StripeCosts   `mapstructure:"costs"`
	Quota                           StripeQuota   `mapstructure:"quota"`
	Webhook                         StripeWebhook `mapstructure:"webhook"`
}

// StripeWebhook is the timing of the durable webhook worker and its admin
// notifications (ADR-067). Each timeout must be shorter than its lease, so a
// claim cannot expire while its own operation may still commit.
type StripeWebhook struct {
	PollInterval     time.Duration `mapstructure:"poll-interval"`
	LeaseDuration    time.Duration `mapstructure:"lease-duration"`
	OperationTimeout time.Duration `mapstructure:"operation-timeout"`
	BackoffMin       time.Duration `mapstructure:"backoff-min"`
	BackoffMax       time.Duration `mapstructure:"backoff-max"`
	// DependencyWaitDeadline runs from an event's first dependency wait;
	// redelivery, restarts and retries never reset it.
	DependencyWaitDeadline    time.Duration `mapstructure:"dependency-wait-deadline"`
	NotificationPollInterval  time.Duration `mapstructure:"notification-poll-interval"`
	NotificationTimeout       time.Duration `mapstructure:"notification-timeout"`
	NotificationLeaseDuration time.Duration `mapstructure:"notification-lease-duration"`
}

// StripePrice holds Stripe Price lookup_keys, not Price IDs.
type StripePrice struct {
	Pro                string `mapstructure:"pro"`
	ProPlus            string `mapstructure:"pro-plus"`
	Max                string `mapstructure:"max"`
	CreditsTopupSmall  string `mapstructure:"credits-topup-small"`
	CreditsTopupMedium string `mapstructure:"credits-topup-medium"`
	CreditsTopupLarge  string `mapstructure:"credits-topup-large"`
}

// Subscription is the lookup_key for a subscription plan ("pro",
// "pro-plus", "max"); "" for any other plan.
func (p StripePrice) Subscription(plan string) string {
	switch plan {
	case "pro":
		return p.Pro
	case "pro-plus":
		return p.ProPlus
	case "max":
		return p.Max
	}
	return ""
}

// Topup is the lookup_key for a credit top-up tier ("small", "medium",
// "large"); "" for any other tier.
func (p StripePrice) Topup(tier string) string {
	switch tier {
	case "small":
		return p.CreditsTopupSmall
	case "medium":
		return p.CreditsTopupMedium
	case "large":
		return p.CreditsTopupLarge
	}
	return ""
}

// SubscriptionPlans maps each subscription plan to its lookup_key.
func (p StripePrice) SubscriptionPlans() map[string]string {
	return map[string]string{"pro": p.Pro, "pro-plus": p.ProPlus, "max": p.Max}
}

// StripeCredits is the credits granted per grant event. 0 means "not
// configured": the ledger rejects a grant of 0, so it fails closed.
type StripeCredits struct {
	SubscriptionPro     int64 `mapstructure:"subscription-pro"`
	SubscriptionProPlus int64 `mapstructure:"subscription-pro-plus"`
	SubscriptionMax     int64 `mapstructure:"subscription-max"`
	TopupSmall          int64 `mapstructure:"topup-small"`
	TopupMedium         int64 `mapstructure:"topup-medium"`
	TopupLarge          int64 `mapstructure:"topup-large"`
}

// Subscription is the credits a subscription plan grants per period; 0 for
// an unknown plan, which the ledger rejects like an unconfigured one.
func (c StripeCredits) Subscription(plan string) int64 {
	switch plan {
	case "pro":
		return c.SubscriptionPro
	case "pro-plus":
		return c.SubscriptionProPlus
	case "max":
		return c.SubscriptionMax
	}
	return 0
}

// Topup is the credits a top-up tier grants; 0 for an unknown tier.
func (c StripeCredits) Topup(tier string) int64 {
	switch tier {
	case "small":
		return c.TopupSmall
	case "medium":
		return c.TopupMedium
	case "large":
		return c.TopupLarge
	}
	return 0
}

type StripeCosts struct {
	Default    TokenPrice `mapstructure:"default"`
	Translate  TokenPrice `mapstructure:"translate"`
	Rephrase   TokenPrice `mapstructure:"rephrase"`
	DefineWord TokenPrice `mapstructure:"define-word"`
}

// TokenPrice: cost = ceil((prompt*WeightIn + completion*WeightOut) / Divisor),
// floored at 1. Divisor 0 or both weights 0 means "not priced yet" and the
// feature fails closed.
type TokenPrice struct {
	WeightIn  int64 `mapstructure:"weight-in"`
	WeightOut int64 `mapstructure:"weight-out"`
	Divisor   int64 `mapstructure:"divisor"`
}

// StripeQuota is the daily dictionary lookup ceiling per tier (ADR-029,
// ADR-059 Decision 6). Both must be positive: there is no "never block"
// value any more.
type StripeQuota struct {
	DictionaryLookupDailyFree int64 `mapstructure:"dictionary-lookup-daily-free"`
	// DictionaryLookupDailyPaid is the paid-tier ceiling (ADR-143). The key
	// keeps its older "subscribed" name so deployed config does not change.
	DictionaryLookupDailyPaid int64 `mapstructure:"dictionary-lookup-daily-subscribed"`
}

// AIWord tunes the AI word fallback (ADR-045). The per-user ceilings use
// 0 for "no ceiling"; CallTimeout 0 means the dictionary package's default.
type AIWord struct {
	MinQuality        int           `mapstructure:"min-quality"`
	CallsPerMinute    int           `mapstructure:"calls-per-minute"`
	CallsPerDay       int           `mapstructure:"calls-per-day"`
	CacheWritesPerDay int           `mapstructure:"cache-writes-per-day"`
	CallTimeout       time.Duration `mapstructure:"call-timeout"`
}

// RateLimit is the per-user request rate limit on signed-in routes
// (ADR-060): a token bucket refilling RequestsPerSecond, holding Burst.
// RequestsPerSecond 0 switches it off.
type RateLimit struct {
	RequestsPerSecond float64 `mapstructure:"requests-per-second"`
	Burst             int     `mapstructure:"burst"`
}

// Review sets the free tier's daily review limit (ADR-177).
type Review struct {
	FreeDailyLimit int `mapstructure:"free-daily-limit"`
}

// Feedback guards user feedback (ADR-076 Decision 5): DailyLimit is how many
// new records one user may submit per UTC day, all kinds together.
type Feedback struct {
	DailyLimit int `mapstructure:"daily-limit"`
}

// AnonymousLookup configures POST /api/anonymous/dictionary/entry (ADR-095
// Decisions 5-6). Enabled false answers every request 403. The two limits
// are served lookups per UTC day and must be positive. ClientIPHeader names
// the request header carrying the client IP (production: CF-Connecting-IP);
// empty means the connection's remote address.
type AnonymousLookup struct {
	Enabled          bool   `mapstructure:"enabled"`
	DeviceDailyLimit int64  `mapstructure:"device-daily-limit"`
	IPDailyLimit     int64  `mapstructure:"ip-daily-limit"`
	ClientIPHeader   string `mapstructure:"client-ip-header"`
}

type Credits struct {
	Trial    Trial    `mapstructure:"trial"`
	Referral Referral `mapstructure:"referral"`
	// LowBalanceThreshold is when /billing/me tells the client the balance
	// is low (ADR-052 Decision 2a). 0 turns that notice off; must not be
	// negative. Default 20.
	LowBalanceThreshold int64 `mapstructure:"low-balance-threshold"`
}

// Referral is the invite-link credits (ADR-051 Decision 7). 0 switches the
// matching grant off. The values are estimates, to be calibrated.
type Referral struct {
	// InviteeBonus is added to the invitee's trial pool on top of ADR-048's
	// trial; InviteeTTLDays is how long that trial lasts from sign-up.
	InviteeBonus   int64 `mapstructure:"invitee-bonus"`
	InviteeTTLDays int   `mapstructure:"invitee-ttl-days"`
	// The referrer's reward for the invitee's first payment: a fixed amount
	// for a subscription, a percentage of the credits for a top-up.
	ReferrerRewardSubscription int64 `mapstructure:"referrer-reward-subscription"`
	ReferrerRewardTopupPercent int64 `mapstructure:"referrer-reward-topup-percent"`
	// RewardDelayDays is the cooling-off period before the reward is paid.
	RewardDelayDays int `mapstructure:"reward-delay-days"`
	// ClaimWindowHours is how long after sign-up an invite can be claimed.
	ClaimWindowHours int `mapstructure:"claim-window-hours"`
}

// Trial is the sign-up trial (ADR-048). Amount 0 switches trials off; the
// call ceilings use 0 for "no ceiling".
type Trial struct {
	Amount         int64 `mapstructure:"amount"`
	TTLDays        int   `mapstructure:"ttl-days"`
	CallsPerMinute int   `mapstructure:"calls-per-minute"`
	CallsPerDay    int   `mapstructure:"calls-per-day"`
}

type Stats struct {
	Ingest       StatsIngest       `mapstructure:"ingest"`
	LookupEvents StatsLookupEvents `mapstructure:"lookup-events"`
}

// Bounds of stats.lookup-events.retention-days (ADR-059 Decision 4). 31:
// WAU and MAU look back 30 days. 100: the privacy policy promises lookup
// events are kept at most 100 days -- change the policy before this.
const (
	MinLookupEventRetentionDays = 31
	MaxLookupEventRetentionDays = 100
)

// StatsLookupEvents is how long lookup events are kept before only their
// daily rollup remains.
type StatsLookupEvents struct {
	RetentionDays int `mapstructure:"retention-days"`
}

// StatsIngest guards reading statistics ingest (ADR-028 Decision 9).
type StatsIngest struct {
	MaxWordsPerReport int64 `mapstructure:"max-words-per-report"`
	LogTTLDays        int   `mapstructure:"log-ttl-days"`
}

// LogTTL is how long a deduplication row is kept.
func (s StatsIngest) LogTTL() time.Duration {
	return time.Duration(s.LogTTLDays) * 24 * time.Hour
}

type User struct {
	LastLoginUpdateInterval time.Duration `mapstructure:"last-login-update-interval"`
}

// Load reads the configuration. path is the -c flag: when set, that file must
// exist and parse. When empty, config.toml is searched for in
// /usr/local/etc/enx/, $HOME/.enx and the working directory, and a missing
// file is fine (k8s ships none). A .env file in the working directory, if
// present, is loaded into the environment first (local development).
//
// The result is validated: a malformed value, a key Config does not know, or
// a forbidden zero is an error, so a config mistake stops the process instead
// of silently falling back.
func Load(path string) (*Config, error) {
	_ = godotenv.Load()

	k := koanf.New(".")
	d := defaults()
	// Only Clerk has an implicit authorized-party claim mapping.
	delete(d, "oidc.authorized-party-claim")
	if err := k.Load(confmap.Provider(d, "."), nil); err != nil {
		return nil, fmt.Errorf("config: defaults: %w", err)
	}

	file := path
	if file == "" {
		file = searchConfigFile()
	}
	if file != "" {
		m, err := readTOML(file)
		if err != nil {
			return nil, fmt.Errorf("config: read %s: %w", file, err)
		}
		if err := k.Load(confmap.Provider(m, ""), nil); err != nil {
			return nil, fmt.Errorf("config: read %s: %w", file, err)
		}
	}

	fileAdmin := k.Cut("admin")
	if err := k.Load(confmap.Provider(envValues(), "."), nil); err != nil {
		return nil, fmt.Errorf("config: environment: %w", err)
	}

	cfg, err := decode[Config](k)
	if err != nil {
		return nil, fmt.Errorf("config: %w", err)
	}
	if cfg.AuthProvider == "clerk" && !k.Exists("oidc.authorized-party-claim") {
		cfg.OIDC.AuthorizedPartyClaim = "azp"
	}
	cfg.File = file
	if err := cfg.resolveAdmin(fileAdmin); err != nil {
		return nil, fmt.Errorf("config: admin: %w", err)
	}

	if k.Exists("oidc.authorized-parties") && !slices.ContainsFunc(cfg.OIDC.AuthorizedParties, func(party string) bool {
		return strings.TrimSpace(party) != ""
	}) {
		return nil, errors.New("config: oidc.authorized-parties must list at least one non-blank value when set")
	}
	cfg.OIDC = cfg.EffectiveOIDC()
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	cfg.resolveTokenPrices(k)
	return cfg, nil
}

// Default is the configuration with nothing but the defaults: no file, no
// environment. Tests start from it and set the fields they care about.
func Default() *Config {
	k := koanf.New(".")
	if err := k.Load(confmap.Provider(defaults(), "."), nil); err != nil {
		panic(fmt.Sprintf("config: defaults do not load: %v", err))
	}
	cfg, err := decode[Config](k)
	if err != nil {
		panic(fmt.Sprintf("config: defaults do not decode: %v", err))
	}
	cfg.resolveTokenPrices(k)
	return cfg
}

// resolveTokenPrices runs after validation so discarded sections cannot hide negatives.
func (c *Config) resolveTokenPrices(k *koanf.Koanf) {
	resolve := func(name string, price TokenPrice) TokenPrice {
		if k.Exists("stripe.costs."+name+".weight-in") && k.Exists("stripe.costs."+name+".weight-out") && k.Exists("stripe.costs."+name+".divisor") {
			return price
		}
		return TokenPrice{}
	}
	fallback := resolve("default", c.Stripe.Costs.Default)
	feature := func(name string, price TokenPrice) TokenPrice {
		if !k.Exists("stripe.costs."+name+".weight-in") && !k.Exists("stripe.costs."+name+".weight-out") && !k.Exists("stripe.costs."+name+".divisor") {
			return fallback
		}
		return resolve(name, price)
	}
	c.Stripe.Costs.Translate = feature("translate", c.Stripe.Costs.Translate)
	c.Stripe.Costs.Rephrase = feature("rephrase", c.Stripe.Costs.Rephrase)
	c.Stripe.Costs.DefineWord = feature("define-word", c.Stripe.Costs.DefineWord)
}

// searchDirs are where Load looks for config.toml when no -c is given, first
// match wins.
func searchDirs() []string {
	dirs := []string{"/usr/local/etc/enx"}
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, ".enx"))
	}
	return append(dirs, ".")
}

// searchConfigFile is the absolute path of the first config.toml in
// searchDirs, "" when there is none.
func searchConfigFile() string {
	for _, dir := range searchDirs() {
		p, err := filepath.Abs(filepath.Join(dir, "config.toml"))
		if err != nil {
			continue
		}
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}

func readTOML(path string) (map[string]any, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return toml.Parser().Unmarshal(b)
}

// envValues is every bound environment variable that is set to something.
// An empty variable counts as unset, so an empty placeholder in a manifest or
// .env does not override the default.
func envValues() map[string]any {
	m := map[string]any{}
	for key, env := range envBindings {
		if v := os.Getenv(env); v != "" {
			m[key] = v
		}
	}
	// A defined but empty algorithm list is a mistake to refuse, not a
	// placeholder to ignore: it would otherwise silently keep the default.
	if v, ok := os.LookupEnv("OIDC_ALLOWED_SIGNING_ALGORITHMS"); ok && v == "" {
		m["oidc.allowed-signing-algorithms"] = ""
	}
	if v, ok := os.LookupEnv("AUTH_PROVIDER"); ok {
		m["auth-provider"] = v
	}
	return m
}

// decode fills a config struct from k. Unknown keys are an error, so a typo in
// config.toml stops the process instead of being ignored. Input is weakly
// typed because environment values are all strings ("9001" -> int).
func decode[T any](k *koanf.Koanf) (*T, error) {
	var cfg T
	err := k.UnmarshalWithConf("", &cfg, koanf.UnmarshalConf{
		Tag: "mapstructure",
		DecoderConfig: &mapstructure.DecoderConfig{
			DecodeHook: mapstructure.ComposeDecodeHookFunc(
				mapstructure.StringToTimeDurationHookFunc(),
				splitOnWhitespace,
				decodeRegistrationApps,
			),
			ErrorUnused:      true,
			WeaklyTypedInput: true,
		},
	})
	if err != nil {
		return nil, err
	}
	return &cfg, nil
}

// splitOnWhitespace decodes a string into a []string by splitting on
// whitespace. The usual decode hook splits on commas, but the deployments set
// CLERK_AUTHORIZED_PARTIES and ADMIN_AUTH_SUBJECTS space-separated; split on
// commas, every signed-in request would fail Clerk's azp check (401). A TOML
// array is already a slice and does not pass through here.
func splitOnWhitespace(from, to reflect.Type, data any) (any, error) {
	if from.Kind() != reflect.String || to != reflect.TypeOf([]string{}) {
		return data, nil
	}
	return strings.Fields(data.(string)), nil
}

// decodeRegistrationApps allows a JSON array of app scopes in the environment.
func decodeRegistrationApps(from, to reflect.Type, data any) (any, error) {
	if from.Kind() != reflect.String || to != reflect.TypeFor[[]RegistrationApp]() {
		return data, nil
	}
	var apps []map[string]any
	err := json.Unmarshal([]byte(data.(string)), &apps)
	return apps, err
}

// Validate reports every malformed value at once. Durations must parse (the
// decoder already rejects one that does not); negative numbers and durations
// are never meaningful. The four keys whose 0 used to fall back silently to a
// default must be positive, and so must both lookup quota ceilings (ADR-059
// Decision 6). Intentional zeros stay valid: Stripe credits and costs at 0
// mean "not configured, fail closed", and the AI word and trial ceilings at
// 0 mean "no ceiling". The Clerk issuer and secret key must agree on the
// instance type (Clerk.validate).
func (c *Config) Validate() error {
	var errs []error
	positive := func(key string, ok bool) {
		if !ok {
			errs = append(errs, fmt.Errorf("config: %s must be positive", key))
		}
	}
	notNegative := func(key string, ok bool) {
		if !ok {
			errs = append(errs, fmt.Errorf("config: %s must not be negative", key))
		}
	}

	if c.Enx.Port < 1 || c.Enx.Port > 65535 {
		errs = append(errs, fmt.Errorf("config: enx.port %d is not a valid port", c.Enx.Port))
	}

	positive("sentence-translate.request-timeout", c.SentenceTranslate.RequestTimeout > 0)
	positive("stats.ingest.max-words-per-report", c.Stats.Ingest.MaxWordsPerReport > 0)
	positive("stats.ingest.log-ttl-days", c.Stats.Ingest.LogTTLDays > 0)
	positive("user.last-login-update-interval", c.User.LastLoginUpdateInterval > 0)

	cr := c.Stripe.Credits
	notNegative("stripe.credits.subscription-pro", cr.SubscriptionPro >= 0)
	notNegative("stripe.credits.subscription-pro-plus", cr.SubscriptionProPlus >= 0)
	notNegative("stripe.credits.subscription-max", cr.SubscriptionMax >= 0)
	notNegative("stripe.credits.topup-small", cr.TopupSmall >= 0)
	notNegative("stripe.credits.topup-medium", cr.TopupMedium >= 0)
	notNegative("stripe.credits.topup-large", cr.TopupLarge >= 0)
	for name, p := range map[string]TokenPrice{
		"default":     c.Stripe.Costs.Default,
		"translate":   c.Stripe.Costs.Translate,
		"rephrase":    c.Stripe.Costs.Rephrase,
		"define-word": c.Stripe.Costs.DefineWord,
	} {
		notNegative("stripe.costs."+name+".weight-in", p.WeightIn >= 0)
		notNegative("stripe.costs."+name+".weight-out", p.WeightOut >= 0)
		notNegative("stripe.costs."+name+".divisor", p.Divisor >= 0)
	}
	q := c.Stripe.Quota
	positive("stripe.quota.dictionary-lookup-daily-free", q.DictionaryLookupDailyFree > 0)
	positive("stripe.quota.dictionary-lookup-daily-subscribed", q.DictionaryLookupDailyPaid > 0)

	wh := c.Stripe.Webhook
	for _, kv := range []struct {
		key string
		d   time.Duration
	}{
		{"poll-interval", wh.PollInterval},
		{"lease-duration", wh.LeaseDuration},
		{"operation-timeout", wh.OperationTimeout},
		{"backoff-min", wh.BackoffMin},
		{"backoff-max", wh.BackoffMax},
		{"dependency-wait-deadline", wh.DependencyWaitDeadline},
		{"notification-poll-interval", wh.NotificationPollInterval},
		{"notification-timeout", wh.NotificationTimeout},
		{"notification-lease-duration", wh.NotificationLeaseDuration},
	} {
		positive("stripe.webhook."+kv.key, kv.d > 0)
	}
	if wh.BackoffMin > wh.BackoffMax {
		errs = append(errs, errors.New("config: stripe.webhook.backoff-min must not exceed stripe.webhook.backoff-max"))
	}
	if wh.OperationTimeout >= wh.LeaseDuration {
		errs = append(errs, errors.New("config: stripe.webhook.operation-timeout must be shorter than stripe.webhook.lease-duration"))
	}
	if wh.NotificationTimeout >= wh.NotificationLeaseDuration {
		errs = append(errs, errors.New("config: stripe.webhook.notification-timeout must be shorter than stripe.webhook.notification-lease-duration"))
	}

	if d := c.Stats.LookupEvents.RetentionDays; d < MinLookupEventRetentionDays || d > MaxLookupEventRetentionDays {
		errs = append(errs, fmt.Errorf("config: stats.lookup-events.retention-days %d is outside %d-%d",
			d, MinLookupEventRetentionDays, MaxLookupEventRetentionDays))
	}

	w := c.AIWord
	if w.MinQuality < 0 || w.MinQuality > 10 {
		errs = append(errs, fmt.Errorf("config: ai-word.min-quality %d is outside 0-10", w.MinQuality))
	}
	notNegative("ai-word.calls-per-minute", w.CallsPerMinute >= 0)
	notNegative("ai-word.calls-per-day", w.CallsPerDay >= 0)
	notNegative("ai-word.cache-writes-per-day", w.CacheWritesPerDay >= 0)
	notNegative("ai-word.call-timeout", w.CallTimeout >= 0)

	t := c.Credits.Trial
	notNegative("credits.trial.amount", t.Amount >= 0)
	notNegative("credits.trial.ttl-days", t.TTLDays >= 0)
	notNegative("credits.trial.calls-per-minute", t.CallsPerMinute >= 0)
	notNegative("credits.trial.calls-per-day", t.CallsPerDay >= 0)
	notNegative("credits.low-balance-threshold", c.Credits.LowBalanceThreshold >= 0)

	r := c.Credits.Referral
	notNegative("credits.referral.invitee-bonus", r.InviteeBonus >= 0)
	notNegative("credits.referral.invitee-ttl-days", r.InviteeTTLDays >= 0)
	notNegative("credits.referral.referrer-reward-subscription", r.ReferrerRewardSubscription >= 0)
	if p := r.ReferrerRewardTopupPercent; p < 0 || p > 100 {
		errs = append(errs, fmt.Errorf("config: credits.referral.referrer-reward-topup-percent %d is outside 0-100", p))
	}
	notNegative("credits.referral.reward-delay-days", r.RewardDelayDays >= 0)
	notNegative("credits.referral.claim-window-hours", r.ClaimWindowHours >= 0)

	rl := c.RateLimit
	notNegative("rate-limit.requests-per-second", rl.RequestsPerSecond >= 0)
	if rl.RequestsPerSecond > 0 {
		positive("rate-limit.burst", rl.Burst > 0)
	}
	positive("feedback.daily-limit", c.Feedback.DailyLimit > 0)
	positive("review.free-daily-limit", c.Review.FreeDailyLimit > 0)
	positive("anonymous-lookup.device-daily-limit", c.AnonymousLookup.DeviceDailyLimit > 0)
	positive("anonymous-lookup.ip-daily-limit", c.AnonymousLookup.IPDailyLimit > 0)

	switch c.AuthProvider {
	case "clerk":
		errs = append(errs, c.Clerk.validate()...)
	case "logto":
		o := c.OIDC
		for key, value := range map[string]string{"issuer": o.Issuer, "jwks-url": o.JWKSURL} {
			u, err := url.Parse(value)
			if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") {
				errs = append(errs, fmt.Errorf("config: oidc.%s must be an absolute HTTP(S) URL in Logto mode", key))
			}
		}
		if strings.TrimSpace(o.Audience) == "" {
			errs = append(errs, errors.New("config: oidc.audience is required in Logto mode"))
		}
		if !slices.ContainsFunc(o.AuthorizedParties, func(p string) bool { return strings.TrimSpace(p) != "" }) {
			errs = append(errs, errors.New("config: oidc.authorized-parties is required in Logto mode"))
		}
		if !slices.Equal(o.AllowedSigningAlgorithms, []string{"ES384"}) {
			errs = append(errs, errors.New("config: oidc.allowed-signing-algorithms must be ES384 in Logto mode"))
		}
	default:
		errs = append(errs, errors.New("config: AUTH_PROVIDER must be clerk or logto"))
	}
	errs = append(errs, c.EffectiveOIDC().validate()...)
	errs = append(errs, c.validateTrialIdentityMode())
	errs = append(errs, c.validateLogtoManagement()...)
	switch c.Account.ProvisioningMode {
	case ProvisioningLegacy, ProvisioningExplicitOnly:
	default:
		errs = append(errs, errors.New("config: account.provisioning-mode must be legacy or explicit-only"))
	}

	return errors.Join(errs...)
}

func defaultDBPath() string {
	if runtime.GOOS == "windows" {
		return "C:\\workspace\\apps\\enx\\enx.db"
	}
	return "/var/lib/enx-api/enx.db"
}

// defaults is the single source of truth for defaults: the app works with
// no config file at all.
func defaults() map[string]any {
	d := map[string]any{}
	set := func(key string, value any) { d[key] = value }

	set("enx.port", 8091)
	set("enx.dev-mode", false)
	set("pinned-sentences-enabled", false)
	set("db.path", defaultDBPath())
	// Production ships no config.toml, so this default is what it runs at;
	// the repo's config.toml sets debug for local development.
	set("log.level", "info")
	// ADR-040: the /metrics listener. Loopback by default; homelab (k8s)
	// sets 0.0.0.0:9091 so the in-cluster Prometheus can reach the pod.
	set("metrics.addr", "127.0.0.1:9091")

	set("ecdict.db_path", "")
	// ADR-030 Decision 0: temporary lookup sampling (see the dictsample
	// package). Off by default -- it is measurement scaffolding with an
	// expiry date, and a deploy that forgets to disable it should cost
	// nothing.
	set("ecdict.sampling", false)

	set("wiktionary.db_path", "")
	set("pronunciation.db_path", "")

	set("resend.api-key", "")
	set("resend.from", "Catglish <no-reply@catglish.com>")
	set("resend.admin-to", "")
	set("resend.reply-to", "support@catglish.com")
	set("beta.welcome-email-enabled", false)
	set("account.welcome-email-enabled", false)
	set("account.provisioning-mode", ProvisioningLegacy)
	set("beta.telegram-group-url", "")
	set("app.frontend-base-url", "https://enx.wiloon.lab")

	set("sentence-translate.provider", "")
	// Per-call provider API timeout. 60s: MiniMax's M-series models "think"
	// before the first response byte, so the original hard-coded 10s timed
	// out on rephrase.
	set("sentence-translate.request-timeout", "60s")

	// Three subscription tiers (2026-08-26 decision) -- see config.toml's
	// [stripe.price] comment.
	set("stripe.price.pro", "enx_pro_monthly")
	set("stripe.price.pro-plus", "enx_pro_plus_monthly")
	set("stripe.price.max", "enx_max_monthly")
	set("stripe.price.credits-topup-small", "enx_credits_topup_small")
	set("stripe.price.credits-topup-medium", "enx_credits_topup_medium")
	set("stripe.price.credits-topup-large", "enx_credits_topup_large")
	// Credit amounts default to 0 (= "not configured"); the
	// checkout.session.completed and invoice.paid webhook handlers treat 0
	// or less as unconfigured and mark the event needs-attention with no
	// grant rather than silently under-crediting, see config.toml's
	// [stripe.credits] comment.
	set("stripe.credits.subscription-pro", 0)
	set("stripe.credits.subscription-pro-plus", 0)
	set("stripe.credits.subscription-max", 0)
	set("stripe.credits.topup-small", 0)
	set("stripe.credits.topup-medium", 0)
	set("stripe.credits.topup-large", 0)
	// Daily dictionary lookup ceilings per tier (ADR-029, ADR-059 Decision
	// 6): free is the product limit, subscribed a backstop against scripts.
	set("stripe.quota.dictionary-lookup-daily-free", 2000)
	set("stripe.quota.dictionary-lookup-daily-subscribed", 20000)
	// Durable webhook worker timing (ADR-067, #297).
	set("stripe.webhook.poll-interval", "5s")
	set("stripe.webhook.lease-duration", "2m")
	set("stripe.webhook.operation-timeout", "30s")
	set("stripe.webhook.backoff-min", "5s")
	set("stripe.webhook.backoff-max", "15m")
	set("stripe.webhook.dependency-wait-deadline", "24h")
	set("stripe.webhook.notification-poll-interval", "1h")
	set("stripe.webhook.notification-timeout", "30s")
	set("stripe.webhook.notification-lease-duration", "2m")

	// AI word fallback tuning (ADR-045). Starting guesses, to be tuned from
	// usage: a definition is cached only at or above min-quality (0-10), and
	// the three ceilings are per user.
	set("ai-word.min-quality", 8)
	set("ai-word.calls-per-minute", 6)
	set("ai-word.calls-per-day", 200)
	set("ai-word.cache-writes-per-day", 50)
	set("ai-word.call-timeout", "45s")

	// Sign-up trial (ADR-048): amount 0 switches trials off; the two call
	// ceilings apply only to trial-only users, 0 = no ceiling.
	set("credits.trial.amount", 100)
	set("credits.trial.ttl-days", 30)
	set("credits.trial.calls-per-minute", 5)
	set("credits.trial.calls-per-day", 30)
	// Popup / billing low-balance notice (ADR-052 Decision 2a). 0 turns
	// that notice off; starting value, to be recalibrated with paid tiers.
	set("credits.low-balance-threshold", 20)

	// Referral credits (ADR-051 Decision 7): estimated values, to be
	// calibrated after internal testing. 0 switches each grant off.
	set("credits.referral.invitee-bonus", 100)
	set("credits.referral.invitee-ttl-days", 30)
	set("credits.referral.referrer-reward-subscription", 300)
	set("credits.referral.referrer-reward-topup-percent", 20)
	set("credits.referral.reward-delay-days", 14)
	set("credits.referral.claim-window-hours", 24)

	// Per-user request rate limit (ADR-060 Decision 3). Starting values, to
	// be tuned from enx_rate_limited_total; 0 req/s switches it off.
	set("rate-limit.requests-per-second", 5)
	set("rate-limit.burst", 60)

	// New user feedback records per user per UTC day, all kinds together
	// (ADR-076 Decision 5): a guard against flooding, never hit in normal use.
	set("feedback.daily-limit", 50)
	set("review.free-daily-limit", 10)

	// Anonymous lookup (ADR-095 Decision 5): on, with the starting daily
	// limits per device and per IP, to be tuned from real use.
	set("anonymous-lookup.enabled", true)
	set("anonymous-lookup.device-daily-limit", 100)
	set("anonymous-lookup.ip-daily-limit", 1000)
	set("anonymous-lookup.client-ip-header", "")

	// Reading statistics ingest guards (ADR-028 Decision 9). The word cap
	// bounds a single session report; the TTL is how long a deduplication
	// row is kept, which only needs to outlive the client's retry window.
	set("reading-positions-enabled", false)
	set("stats.ingest.max-words-per-report", 50000)
	set("stats.ingest.log-ttl-days", 7)
	// Lookup events are kept this many days, then only their daily rollup
	// (ADR-059 Decision 4). Validated against 31-100.
	set("stats.lookup-events.retention-days", 90)

	// Throttle for last_login_time/updated_at writes on every authenticated
	// request (see docs/archive/PERF_FIRST_QUERY_LATENCY.md) — only re-write when the
	// previous value is older than this interval.
	set("user.last-login-update-interval", "5m")

	// ADR-036: the verifier's Clerk-compatible claim and algorithm defaults.
	// The issuer, JWKS URL and party list default from clerk.* (EffectiveOIDC).
	set("auth-provider", "clerk")
	set("oidc.authorized-party-claim", "azp")
	set("oidc.allowed-signing-algorithms", []string{"RS256"})
	set("oidc.subject-claim", "sub")
	set("oidc.email-claim", "email")
	set("oidc.name-claim", "name")
	set("oidc.image-url-claim", "image_url")

	// Unset: the ops user-stats endpoint is off (ADR-058 Decision 4).
	set("ops.stats-token", "")
	return d
}

// envBindings is the only way an environment variable reaches the config:
// there is no automatic KEY_NAME -> key.name mapping. viper's AutomaticEnv()
// used to shadow ANY top-level key segment with an identically-named OS env
// var, e.g. "user.last-login-update-interval" silently resolved to "" because
// $USER is set in virtually every shell/container.
// TestUserEnvVarDoesNotShadowUserKeys is the regression test.
//
// Every key a containerised deployment needs must be here: the image ships no
// config.toml. API keys and secrets are env-only, never written to
// config.toml.
var envBindings = map[string]string{
	"enx.port":        "ENX_PORT",
	"enx.dev-mode":    "ENX_DEV_MODE",
	"db.path":         "DB_PATH",
	"log.level":       "LOG_LEVEL",
	"metrics.addr":    "METRICS_ADDR",
	"ecdict.db_path":  "ECDICT_DB_PATH",
	"ecdict.sampling": "ECDICT_SAMPLING",

	"pinned-sentences-enabled": "PINNED_SENTENCES_ENABLED",

	"wiktionary.db_path":    "WIKTIONARY_DB_PATH",
	"pronunciation.db_path": "PRONUNCIATION_DB_PATH",

	"resend.api-key":             "RESEND_API_KEY",
	"resend.from":                "RESEND_FROM",
	"resend.admin-to":            "RESEND_ADMIN_TO",
	"resend.reply-to":            "RESEND_REPLY_TO",
	"beta.welcome-email-enabled": "BETA_WELCOME_EMAIL_ENABLED",
	"beta.telegram-group-url":    "BETA_TELEGRAM_GROUP_URL",
	"app.frontend-base-url":      "APP_FRONTEND_BASE_URL",

	"reading-positions-enabled": "READING_POSITIONS_ENABLED",

	// authorized-parties is space-separated, see splitOnWhitespace.
	"clerk.issuer":             "CLERK_ISSUER",
	"clerk.authorized-parties": "CLERK_AUTHORIZED_PARTIES",
	"clerk.jwks-url":           "CLERK_JWKS_URL",
	// Clerk Backend API key (ADR-062): homelab mounts it from the enx-clerk
	// Secret, prod reads it from /opt/enx/enx-api.env.
	"clerk.secret-key": "CLERK_SECRET_KEY",
	// ADR-036 token verifier; list values are space-separated.
	"auth-provider":                   "AUTH_PROVIDER",
	"oidc.issuer":                     "OIDC_ISSUER",
	"oidc.jwks-url":                   "OIDC_JWKS_URL",
	"oidc.audience":                   "OIDC_AUDIENCE",
	"oidc.authorized-parties":         "OIDC_AUTHORIZED_PARTIES",
	"oidc.authorized-party-claim":     "OIDC_AUTHORIZED_PARTY_CLAIM",
	"oidc.allowed-signing-algorithms": "OIDC_ALLOWED_SIGNING_ALGORITHMS",
	"oidc.subject-claim":              "OIDC_SUBJECT_CLAIM",
	"oidc.email-claim":                "OIDC_EMAIL_CLAIM",
	"oidc.name-claim":                 "OIDC_NAME_CLAIM",
	"oidc.image-url-claim":            "OIDC_IMAGE_URL_CLAIM",
	"logto-management.client-id":      "LOGTO_MANAGEMENT_CLIENT_ID",
	"logto-management.client-secret":  "LOGTO_MANAGEMENT_CLIENT_SECRET",
	"logto-management.resource":       "LOGTO_MANAGEMENT_RESOURCE",
	// ADR-062 Decision 3: the trial grant record's email HMAC key.
	"account.email-hmac-key":                    "ACCOUNT_EMAIL_HMAC_KEY",
	"account.trial-identity-mode":               "ACCOUNT_TRIAL_IDENTITY_MODE",
	"account.welcome-email-enabled":             "ACCOUNT_WELCOME_EMAIL_ENABLED",
	"account.logto-registration.website-origin": "ACCOUNT_LOGTO_REGISTRATION_WEBSITE_ORIGIN",
	"account.clerk-registration.website-origin": "ACCOUNT_CLERK_REGISTRATION_WEBSITE_ORIGIN",
	"account.logto-registration.client-id":      "ACCOUNT_LOGTO_REGISTRATION_CLIENT_ID",
	"account.clerk-registration.client-id":      "ACCOUNT_CLERK_REGISTRATION_CLIENT_ID",
	"account.logto-registration.client-secret":  "ACCOUNT_LOGTO_REGISTRATION_CLIENT_SECRET",
	"account.clerk-registration.client-secret":  "ACCOUNT_CLERK_REGISTRATION_CLIENT_SECRET",
	"account.registration-apps":                 "ACCOUNT_REGISTRATION_APPS",
	"account.provisioning-mode":                 "ACCOUNT_PROVISIONING_MODE",
	// Space-separated external auth subjects allowed to call POST /api/admin/*.
	// Empty => admin endpoints are effectively off.
	"admin.auth-subjects": "ADMIN_AUTH_SUBJECTS",

	// Sentence translation (TASK-SPEC-enx-chrome-sentence-translation-sidepanel.md
	// §3.5). provider and the per-provider model/base-url are bindable too so
	// k8s can set them without a config file. base-url matters for MiniMax: a
	// platform.minimaxi.com (China) key must hit https://api.minimaxi.com/v1,
	// not https://api.minimax.io/v1, or every call 401s with "invalid api key
	// (2049)".
	"sentence-translate.provider":                  "SENTENCE_TRANSLATE_PROVIDER",
	"sentence-translate.request-timeout":           "SENTENCE_TRANSLATE_REQUEST_TIMEOUT",
	"sentence-translate.kimi.api-key":              "KIMI_API_KEY",
	"sentence-translate.kimi.base-url":             "SENTENCE_TRANSLATE_KIMI_BASE_URL",
	"sentence-translate.kimi.model":                "SENTENCE_TRANSLATE_KIMI_MODEL",
	"sentence-translate.kimi.rephrase-model":       "SENTENCE_TRANSLATE_KIMI_REPHRASE_MODEL",
	"sentence-translate.minimax.api-key":           "MINIMAX_API_KEY",
	"sentence-translate.minimax.base-url":          "SENTENCE_TRANSLATE_MINIMAX_BASE_URL",
	"sentence-translate.minimax.model":             "SENTENCE_TRANSLATE_MINIMAX_MODEL",
	"sentence-translate.minimax.group-id":          "SENTENCE_TRANSLATE_MINIMAX_GROUP_ID",
	"sentence-translate.bedrock.region":            "SENTENCE_TRANSLATE_BEDROCK_REGION",
	"sentence-translate.bedrock.model-id":          "SENTENCE_TRANSLATE_BEDROCK_MODEL_ID",
	"sentence-translate.deepseek.api-key":          "DEEPSEEK_API_KEY",
	"sentence-translate.deepseek.base-url":         "SENTENCE_TRANSLATE_DEEPSEEK_BASE_URL",
	"sentence-translate.deepseek.model":            "SENTENCE_TRANSLATE_DEEPSEEK_MODEL",
	"sentence-translate.deepseek.rephrase-model":   "SENTENCE_TRANSLATE_DEEPSEEK_REPHRASE_MODEL",
	"sentence-translate.gemini.api-key":            "GEMINI_API_KEY",
	"sentence-translate.gemini.base-url":           "SENTENCE_TRANSLATE_GEMINI_BASE_URL",
	"sentence-translate.gemini.model":              "SENTENCE_TRANSLATE_GEMINI_MODEL",
	"sentence-translate.gemini.rephrase-model":     "SENTENCE_TRANSLATE_GEMINI_REPHRASE_MODEL",
	"sentence-translate.openrouter.api-key":        "OPENROUTER_API_KEY",
	"sentence-translate.openrouter.base-url":       "SENTENCE_TRANSLATE_OPENROUTER_BASE_URL",
	"sentence-translate.openrouter.model":          "SENTENCE_TRANSLATE_OPENROUTER_MODEL",
	"sentence-translate.openrouter.rephrase-model": "SENTENCE_TRANSLATE_OPENROUTER_REPHRASE_MODEL",

	"stripe.api-base-url":                       "STRIPE_API_BASE_URL",
	"stripe.secret-key":                         "STRIPE_SECRET_KEY",
	"stripe.webhook-secret":                     "STRIPE_WEBHOOK_SECRET",
	"stripe.portal-configuration-id":            "STRIPE_PORTAL_CONFIGURATION_ID",
	"stripe.portal-restricted-configuration-id": "STRIPE_PORTAL_RESTRICTED_CONFIGURATION_ID",
	// The credit amounts MUST be settable by env: without a binding a
	// containerised deployment was stuck at the 0 default -- a successful
	// subscription granted nothing and every aitranslate request then 502'd.
	"stripe.credits.subscription-pro":      "STRIPE_CREDITS_SUBSCRIPTION_PRO",
	"stripe.credits.subscription-pro-plus": "STRIPE_CREDITS_SUBSCRIPTION_PRO_PLUS",
	"stripe.credits.subscription-max":      "STRIPE_CREDITS_SUBSCRIPTION_MAX",
	"stripe.credits.topup-small":           "STRIPE_CREDITS_TOPUP_SMALL",
	"stripe.credits.topup-medium":          "STRIPE_CREDITS_TOPUP_MEDIUM",
	"stripe.credits.topup-large":           "STRIPE_CREDITS_TOPUP_LARGE",

	"stripe.costs.default.weight-in":      "STRIPE_COSTS_DEFAULT_WEIGHT_IN",
	"stripe.costs.default.weight-out":     "STRIPE_COSTS_DEFAULT_WEIGHT_OUT",
	"stripe.costs.default.divisor":        "STRIPE_COSTS_DEFAULT_DIVISOR",
	"stripe.costs.translate.weight-in":    "STRIPE_COSTS_TRANSLATE_WEIGHT_IN",
	"stripe.costs.translate.weight-out":   "STRIPE_COSTS_TRANSLATE_WEIGHT_OUT",
	"stripe.costs.translate.divisor":      "STRIPE_COSTS_TRANSLATE_DIVISOR",
	"stripe.costs.rephrase.weight-in":     "STRIPE_COSTS_REPHRASE_WEIGHT_IN",
	"stripe.costs.rephrase.weight-out":    "STRIPE_COSTS_REPHRASE_WEIGHT_OUT",
	"stripe.costs.rephrase.divisor":       "STRIPE_COSTS_REPHRASE_DIVISOR",
	"stripe.costs.define-word.weight-in":  "STRIPE_COSTS_DEFINE_WORD_WEIGHT_IN",
	"stripe.costs.define-word.weight-out": "STRIPE_COSTS_DEFINE_WORD_WEIGHT_OUT",
	"stripe.costs.define-word.divisor":    "STRIPE_COSTS_DEFINE_WORD_DIVISOR",

	"stripe.quota.dictionary-lookup-daily-free":       "STRIPE_QUOTA_DICTIONARY_LOOKUP_DAILY_FREE",
	"stripe.quota.dictionary-lookup-daily-subscribed": "STRIPE_QUOTA_DICTIONARY_LOOKUP_DAILY_SUBSCRIBED",

	"stripe.webhook.poll-interval":               "STRIPE_WEBHOOK_POLL_INTERVAL",
	"stripe.webhook.lease-duration":              "STRIPE_WEBHOOK_LEASE_DURATION",
	"stripe.webhook.operation-timeout":           "STRIPE_WEBHOOK_OPERATION_TIMEOUT",
	"stripe.webhook.backoff-min":                 "STRIPE_WEBHOOK_BACKOFF_MIN",
	"stripe.webhook.backoff-max":                 "STRIPE_WEBHOOK_BACKOFF_MAX",
	"stripe.webhook.dependency-wait-deadline":    "STRIPE_WEBHOOK_DEPENDENCY_WAIT_DEADLINE",
	"stripe.webhook.notification-poll-interval":  "STRIPE_WEBHOOK_NOTIFICATION_POLL_INTERVAL",
	"stripe.webhook.notification-timeout":        "STRIPE_WEBHOOK_NOTIFICATION_TIMEOUT",
	"stripe.webhook.notification-lease-duration": "STRIPE_WEBHOOK_NOTIFICATION_LEASE_DURATION",

	"ai-word.min-quality":          "AI_WORD_MIN_QUALITY",
	"ai-word.calls-per-minute":     "AI_WORD_CALLS_PER_MINUTE",
	"ai-word.calls-per-day":        "AI_WORD_CALLS_PER_DAY",
	"ai-word.cache-writes-per-day": "AI_WORD_CACHE_WRITES_PER_DAY",
	"ai-word.call-timeout":         "AI_WORD_CALL_TIMEOUT",

	"credits.trial.amount":           "CREDITS_TRIAL_AMOUNT",
	"credits.trial.ttl-days":         "CREDITS_TRIAL_TTL_DAYS",
	"credits.trial.calls-per-minute": "CREDITS_TRIAL_CALLS_PER_MINUTE",
	"credits.trial.calls-per-day":    "CREDITS_TRIAL_CALLS_PER_DAY",
	"credits.low-balance-threshold":  "CREDITS_LOW_BALANCE_THRESHOLD",

	"credits.referral.invitee-bonus":                 "CREDITS_REFERRAL_INVITEE_BONUS",
	"credits.referral.invitee-ttl-days":              "CREDITS_REFERRAL_INVITEE_TTL_DAYS",
	"credits.referral.referrer-reward-subscription":  "CREDITS_REFERRAL_REFERRER_REWARD_SUBSCRIPTION",
	"credits.referral.referrer-reward-topup-percent": "CREDITS_REFERRAL_REFERRER_REWARD_TOPUP_PERCENT",
	"credits.referral.reward-delay-days":             "CREDITS_REFERRAL_REWARD_DELAY_DAYS",
	"credits.referral.claim-window-hours":            "CREDITS_REFERRAL_CLAIM_WINDOW_HOURS",

	"rate-limit.requests-per-second": "RATE_LIMIT_REQUESTS_PER_SECOND",
	"rate-limit.burst":               "RATE_LIMIT_BURST",

	"feedback.daily-limit":    "FEEDBACK_DAILY_LIMIT",
	"review.free-daily-limit": "REVIEW_FREE_DAILY_LIMIT",

	"anonymous-lookup.enabled":            "ANONYMOUS_LOOKUP_ENABLED",
	"anonymous-lookup.device-daily-limit": "ANONYMOUS_LOOKUP_DEVICE_DAILY_LIMIT",
	"anonymous-lookup.ip-daily-limit":     "ANONYMOUS_LOOKUP_IP_DAILY_LIMIT",
	"anonymous-lookup.client-ip-header":   "ANONYMOUS_LOOKUP_CLIENT_IP_HEADER",

	"stats.ingest.max-words-per-report":  "STATS_INGEST_MAX_WORDS_PER_REPORT",
	"stats.ingest.log-ttl-days":          "STATS_INGEST_LOG_TTL_DAYS",
	"stats.lookup-events.retention-days": "STATS_LOOKUP_EVENTS_RETENTION_DAYS",

	// Bearer token for GET /api/ops/user-stats/daily (Grafana Infinity).
	"ops.stats-token": "OPS_STATS_TOKEN",

	"user.last-login-update-interval": "USER_LAST_LOGIN_UPDATE_INTERVAL",
}
