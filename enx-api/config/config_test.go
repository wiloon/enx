package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// isolate keeps Load from finding a real config file or .env: it searches the
// working directory and $HOME/.enx, and a developer's personal
// $HOME/.enx/config.toml must not leak into the tests. It also clears every
// bound env var, so a value exported in the developer's shell (say
// ENX_DEV_MODE=true) cannot change a result. /usr/local/etc/enx/ is the one
// search path this cannot redirect; loadDefaults turns a hit there into an
// explicit failure.
func isolate(t *testing.T) {
	t.Helper()
	t.Chdir(t.TempDir())
	t.Setenv("HOME", t.TempDir())
	for _, env := range envBindings {
		t.Setenv(env, "")
		_ = os.Unsetenv(env)
	}
}

func loadDefaults(t *testing.T) *Config {
	t.Helper()
	cfg, err := Load("")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.File != "" {
		t.Fatalf("a config file leaked into the defaults-only test: %s", cfg.File)
	}
	return cfg
}

func writeTOML(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestLoadDefaults(t *testing.T) {
	isolate(t)
	cfg := loadDefaults(t)

	checks := []struct {
		name      string
		got, want any
	}{
		{"enx.port", cfg.Enx.Port, 8091},
		{"enx.dev-mode", cfg.Enx.DevMode, false},
		{"db.path", cfg.DB.Path, defaultDBPath()},
		// Production has no config.toml: without LOG_LEVEL it must not log at debug.
		{"log.level", cfg.Log.Level, "info"},
		{"metrics.addr", cfg.Metrics.Addr, "127.0.0.1:9091"},
		{"ecdict.sampling", cfg.Ecdict.Sampling, false},
		{"resend.from", cfg.Resend.From, "Catglish <no-reply@catglish.com>"},
		{"account.welcome-email-enabled", cfg.Account.WelcomeEmailEnabled, false},
		{"app.frontend-base-url", cfg.App.FrontendBaseURL, "https://enx.wiloon.lab"},
		{"sentence-translate.request-timeout", cfg.SentenceTranslate.RequestTimeout, 60 * time.Second},
		{"stripe.price.pro", cfg.Stripe.Price.Pro, "enx_pro_monthly"},
		{"stripe.price.credits-topup-large", cfg.Stripe.Price.CreditsTopupLarge, "enx_credits_topup_large"},
		// Unpriced and unconfigured by default: the features fail closed.
		{"stripe.credits.subscription-pro", cfg.Stripe.Credits.SubscriptionPro, int64(0)},
		{"stripe.costs.rephrase.divisor", cfg.Stripe.Costs.Rephrase.Divisor, int64(0)},
		// Both tiers have a real ceiling (ADR-059 Decision 6).
		{"stripe.quota.dictionary-lookup-daily-free", cfg.Stripe.Quota.DictionaryLookupDailyFree, int64(2000)},
		{"stripe.quota.dictionary-lookup-daily-subscribed", cfg.Stripe.Quota.DictionaryLookupDailyPaid, int64(20000)},
		// Webhook worker timing (ADR-067, #297).
		{"stripe.webhook.poll-interval", cfg.Stripe.Webhook.PollInterval, 5 * time.Second},
		{"stripe.webhook.lease-duration", cfg.Stripe.Webhook.LeaseDuration, 2 * time.Minute},
		{"stripe.webhook.operation-timeout", cfg.Stripe.Webhook.OperationTimeout, 30 * time.Second},
		{"stripe.webhook.backoff-min", cfg.Stripe.Webhook.BackoffMin, 5 * time.Second},
		{"stripe.webhook.backoff-max", cfg.Stripe.Webhook.BackoffMax, 15 * time.Minute},
		{"stripe.webhook.dependency-wait-deadline", cfg.Stripe.Webhook.DependencyWaitDeadline, 24 * time.Hour},
		{"stripe.webhook.notification-poll-interval", cfg.Stripe.Webhook.NotificationPollInterval, time.Hour},
		{"stripe.webhook.notification-timeout", cfg.Stripe.Webhook.NotificationTimeout, 30 * time.Second},
		{"stripe.webhook.notification-lease-duration", cfg.Stripe.Webhook.NotificationLeaseDuration, 2 * time.Minute},
		{"ai-word.min-quality", cfg.AIWord.MinQuality, 8},
		{"ai-word.call-timeout", cfg.AIWord.CallTimeout, 45 * time.Second},
		{"credits.trial.amount", cfg.Credits.Trial.Amount, int64(100)},
		{"credits.trial.ttl-days", cfg.Credits.Trial.TTLDays, 30},
		{"credits.trial.calls-per-day", cfg.Credits.Trial.CallsPerDay, 30},
		{"credits.low-balance-threshold", cfg.Credits.LowBalanceThreshold, int64(20)},
		// Referral credits (ADR-051 Decision 7): estimates, calibrated later.
		{"credits.referral.invitee-bonus", cfg.Credits.Referral.InviteeBonus, int64(100)},
		{"credits.referral.invitee-ttl-days", cfg.Credits.Referral.InviteeTTLDays, 30},
		{"credits.referral.referrer-reward-subscription", cfg.Credits.Referral.ReferrerRewardSubscription, int64(300)},
		{"credits.referral.referrer-reward-topup-percent", cfg.Credits.Referral.ReferrerRewardTopupPercent, int64(20)},
		{"credits.referral.reward-delay-days", cfg.Credits.Referral.RewardDelayDays, 14},
		{"credits.referral.claim-window-hours", cfg.Credits.Referral.ClaimWindowHours, 24},
		{"stats.ingest.max-words-per-report", cfg.Stats.Ingest.MaxWordsPerReport, int64(50000)},
		{"stats.ingest.log-ttl-days", cfg.Stats.Ingest.LogTTLDays, 7},
		{"stats.lookup-events.retention-days", cfg.Stats.LookupEvents.RetentionDays, 90},
		{"user.last-login-update-interval", cfg.User.LastLoginUpdateInterval, 5 * time.Minute},
		// On by default, local development included (ADR-060 Decision 3).
		{"rate-limit.requests-per-second", cfg.RateLimit.RequestsPerSecond, 5.0},
		{"rate-limit.burst", cfg.RateLimit.Burst, 60},
		// ADR-076 Decision 5: all feedback kinds together, per user per UTC day.
		{"feedback.daily-limit", cfg.Feedback.DailyLimit, 50},
		{"review.free-daily-limit", cfg.Review.FreeDailyLimit, 10},
		// ADR-095 Decision 5: starting values; the switch is on; an empty
		// header means the connection's remote address.
		{"anonymous-lookup.enabled", cfg.AnonymousLookup.Enabled, true},
		{"anonymous-lookup.device-daily-limit", cfg.AnonymousLookup.DeviceDailyLimit, int64(100)},
		{"anonymous-lookup.ip-daily-limit", cfg.AnonymousLookup.IPDailyLimit, int64(1000)},
		{"anonymous-lookup.client-ip-header", cfg.AnonymousLookup.ClientIPHeader, ""},
	}
	for _, c := range checks {
		if c.got != c.want {
			t.Errorf("%s = %v, want %v", c.name, c.got, c.want)
		}
	}
}

func TestDefaultMatchesLoadWithNothingSet(t *testing.T) {
	isolate(t)
	if got, want := Default(), loadDefaults(t); !reflect.DeepEqual(got, want) {
		t.Errorf("Default() = %+v\nLoad(\"\") = %+v", got, want)
	}
	if err := Default().Validate(); err != nil {
		t.Errorf("Default().Validate() = %v", err)
	}
}

// Regression guard: viper's AutomaticEnv() used to be enabled, which made
// "user.last-login-update-interval" resolve to $USER's shadow ("") instead of
// its "5m" default.
func TestUserEnvVarDoesNotShadowUserKeys(t *testing.T) {
	isolate(t)
	t.Setenv("USER", "someone")

	if got := loadDefaults(t).User.LastLoginUpdateInterval; got != 5*time.Minute {
		t.Errorf("user.last-login-update-interval = %v, want 5m", got)
	}
}

// An env var set to "" counts as unset: k8s manifests and .env templates
// carry empty placeholders, and they must not override a default.
func TestEmptyEnvVarKeepsDefault(t *testing.T) {
	isolate(t)
	t.Setenv("ENX_PORT", "")
	t.Setenv("LOG_LEVEL", "")

	cfg := loadDefaults(t)
	if cfg.Enx.Port != 8091 {
		t.Errorf("enx.port = %d, want the 8091 default", cfg.Enx.Port)
	}
	if cfg.Log.Level != "info" {
		t.Errorf("log.level = %q, want the info default", cfg.Log.Level)
	}
}

// A searched-for file is reported by its absolute path, so the startup log
// says which of the search directories won.
func TestLoadSearchedPathIsAbsolute(t *testing.T) {
	isolate(t)
	if err := os.WriteFile("config.toml", []byte("[enx]\nport = 9003\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load("")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !filepath.IsAbs(cfg.File) || filepath.Base(cfg.File) != "config.toml" {
		t.Errorf("File = %q, want an absolute path to config.toml", cfg.File)
	}
}

// envVars is every environment variable the app reads, copied from the
// BindEnv calls of the former utils/viper.go plus DB_PATH (read by sqlitex
// before #45).
// Deliberately not derived from envBindings: dropping a binding there must
// fail this test.
var envVars = map[string]string{
	"PINNED_SENTENCES_ENABLED":                        "pinned-sentences-enabled",
	"AUTH_PROVIDER":                                   "auth-provider",
	"STRIPE_COSTS_DEFAULT_WEIGHT_IN":                  "stripe.costs.default.weight-in",
	"STRIPE_COSTS_DEFAULT_WEIGHT_OUT":                 "stripe.costs.default.weight-out",
	"STRIPE_COSTS_DEFAULT_DIVISOR":                    "stripe.costs.default.divisor",
	"STRIPE_API_BASE_URL":                             "stripe.api-base-url",
	"ENX_PORT":                                        "enx.port",
	"ENX_DEV_MODE":                                    "enx.dev-mode",
	"DB_PATH":                                         "db.path",
	"LOG_LEVEL":                                       "log.level",
	"METRICS_ADDR":                                    "metrics.addr",
	"ECDICT_DB_PATH":                                  "ecdict.db_path",
	"ECDICT_SAMPLING":                                 "ecdict.sampling",
	"WIKTIONARY_DB_PATH":                              "wiktionary.db_path",
	"PRONUNCIATION_DB_PATH":                           "pronunciation.db_path",
	"RESEND_API_KEY":                                  "resend.api-key",
	"RESEND_FROM":                                     "resend.from",
	"RESEND_ADMIN_TO":                                 "resend.admin-to",
	"RESEND_REPLY_TO":                                 "resend.reply-to",
	"BETA_WELCOME_EMAIL_ENABLED":                      "beta.welcome-email-enabled",
	"BETA_TELEGRAM_GROUP_URL":                         "beta.telegram-group-url",
	"APP_FRONTEND_BASE_URL":                           "app.frontend-base-url",
	"CLERK_ISSUER":                                    "clerk.issuer",
	"CLERK_AUTHORIZED_PARTIES":                        "clerk.authorized-parties",
	"CLERK_JWKS_URL":                                  "clerk.jwks-url",
	"CLERK_SECRET_KEY":                                "clerk.secret-key",
	"OIDC_ISSUER":                                     "oidc.issuer",
	"OIDC_JWKS_URL":                                   "oidc.jwks-url",
	"OIDC_AUDIENCE":                                   "oidc.audience",
	"OIDC_AUTHORIZED_PARTIES":                         "oidc.authorized-parties",
	"OIDC_AUTHORIZED_PARTY_CLAIM":                     "oidc.authorized-party-claim",
	"OIDC_ALLOWED_SIGNING_ALGORITHMS":                 "oidc.allowed-signing-algorithms",
	"OIDC_SUBJECT_CLAIM":                              "oidc.subject-claim",
	"OIDC_EMAIL_CLAIM":                                "oidc.email-claim",
	"OIDC_NAME_CLAIM":                                 "oidc.name-claim",
	"OIDC_IMAGE_URL_CLAIM":                            "oidc.image-url-claim",
	"LOGTO_MANAGEMENT_CLIENT_ID":                      "logto-management.client-id",
	"LOGTO_MANAGEMENT_CLIENT_SECRET":                  "logto-management.client-secret",
	"LOGTO_MANAGEMENT_RESOURCE":                       "logto-management.resource",
	"ACCOUNT_EMAIL_HMAC_KEY":                          "account.email-hmac-key",
	"ACCOUNT_TRIAL_IDENTITY_MODE":                     "account.trial-identity-mode",
	"ACCOUNT_LOGTO_REGISTRATION_WEBSITE_ORIGIN":       "account.logto-registration.website-origin",
	"ACCOUNT_CLERK_REGISTRATION_WEBSITE_ORIGIN":       "account.clerk-registration.website-origin",
	"ACCOUNT_LOGTO_REGISTRATION_CLIENT_ID":            "account.logto-registration.client-id",
	"ACCOUNT_CLERK_REGISTRATION_CLIENT_ID":            "account.clerk-registration.client-id",
	"ACCOUNT_LOGTO_REGISTRATION_CLIENT_SECRET":        "account.logto-registration.client-secret",
	"ACCOUNT_CLERK_REGISTRATION_CLIENT_SECRET":        "account.clerk-registration.client-secret",
	"ACCOUNT_REGISTRATION_APPS":                       "account.registration-apps",
	"ACCOUNT_PROVISIONING_MODE":                       "account.provisioning-mode",
	"ACCOUNT_WELCOME_EMAIL_ENABLED":                   "account.welcome-email-enabled",
	"ADMIN_AUTH_SUBJECTS":                             "admin.auth-subjects",
	"SENTENCE_TRANSLATE_PROVIDER":                     "sentence-translate.provider",
	"SENTENCE_TRANSLATE_REQUEST_TIMEOUT":              "sentence-translate.request-timeout",
	"KIMI_API_KEY":                                    "sentence-translate.kimi.api-key",
	"SENTENCE_TRANSLATE_KIMI_BASE_URL":                "sentence-translate.kimi.base-url",
	"SENTENCE_TRANSLATE_KIMI_MODEL":                   "sentence-translate.kimi.model",
	"SENTENCE_TRANSLATE_KIMI_REPHRASE_MODEL":          "sentence-translate.kimi.rephrase-model",
	"MINIMAX_API_KEY":                                 "sentence-translate.minimax.api-key",
	"SENTENCE_TRANSLATE_MINIMAX_BASE_URL":             "sentence-translate.minimax.base-url",
	"SENTENCE_TRANSLATE_MINIMAX_MODEL":                "sentence-translate.minimax.model",
	"SENTENCE_TRANSLATE_MINIMAX_GROUP_ID":             "sentence-translate.minimax.group-id",
	"SENTENCE_TRANSLATE_BEDROCK_REGION":               "sentence-translate.bedrock.region",
	"SENTENCE_TRANSLATE_BEDROCK_MODEL_ID":             "sentence-translate.bedrock.model-id",
	"DEEPSEEK_API_KEY":                                "sentence-translate.deepseek.api-key",
	"SENTENCE_TRANSLATE_DEEPSEEK_BASE_URL":            "sentence-translate.deepseek.base-url",
	"SENTENCE_TRANSLATE_DEEPSEEK_MODEL":               "sentence-translate.deepseek.model",
	"SENTENCE_TRANSLATE_DEEPSEEK_REPHRASE_MODEL":      "sentence-translate.deepseek.rephrase-model",
	"GEMINI_API_KEY":                                  "sentence-translate.gemini.api-key",
	"SENTENCE_TRANSLATE_GEMINI_BASE_URL":              "sentence-translate.gemini.base-url",
	"SENTENCE_TRANSLATE_GEMINI_MODEL":                 "sentence-translate.gemini.model",
	"SENTENCE_TRANSLATE_GEMINI_REPHRASE_MODEL":        "sentence-translate.gemini.rephrase-model",
	"OPENROUTER_API_KEY":                              "sentence-translate.openrouter.api-key",
	"SENTENCE_TRANSLATE_OPENROUTER_BASE_URL":          "sentence-translate.openrouter.base-url",
	"SENTENCE_TRANSLATE_OPENROUTER_MODEL":             "sentence-translate.openrouter.model",
	"SENTENCE_TRANSLATE_OPENROUTER_REPHRASE_MODEL":    "sentence-translate.openrouter.rephrase-model",
	"STRIPE_SECRET_KEY":                               "stripe.secret-key",
	"STRIPE_WEBHOOK_SECRET":                           "stripe.webhook-secret",
	"STRIPE_PORTAL_CONFIGURATION_ID":                  "stripe.portal-configuration-id",
	"STRIPE_PORTAL_RESTRICTED_CONFIGURATION_ID":       "stripe.portal-restricted-configuration-id",
	"STRIPE_CREDITS_SUBSCRIPTION_PRO":                 "stripe.credits.subscription-pro",
	"STRIPE_CREDITS_SUBSCRIPTION_PRO_PLUS":            "stripe.credits.subscription-pro-plus",
	"STRIPE_CREDITS_SUBSCRIPTION_MAX":                 "stripe.credits.subscription-max",
	"STRIPE_CREDITS_TOPUP_SMALL":                      "stripe.credits.topup-small",
	"STRIPE_CREDITS_TOPUP_MEDIUM":                     "stripe.credits.topup-medium",
	"STRIPE_CREDITS_TOPUP_LARGE":                      "stripe.credits.topup-large",
	"STRIPE_COSTS_TRANSLATE_WEIGHT_IN":                "stripe.costs.translate.weight-in",
	"STRIPE_COSTS_TRANSLATE_WEIGHT_OUT":               "stripe.costs.translate.weight-out",
	"STRIPE_COSTS_TRANSLATE_DIVISOR":                  "stripe.costs.translate.divisor",
	"STRIPE_COSTS_REPHRASE_WEIGHT_IN":                 "stripe.costs.rephrase.weight-in",
	"STRIPE_COSTS_REPHRASE_WEIGHT_OUT":                "stripe.costs.rephrase.weight-out",
	"STRIPE_COSTS_REPHRASE_DIVISOR":                   "stripe.costs.rephrase.divisor",
	"STRIPE_COSTS_DEFINE_WORD_WEIGHT_IN":              "stripe.costs.define-word.weight-in",
	"STRIPE_COSTS_DEFINE_WORD_WEIGHT_OUT":             "stripe.costs.define-word.weight-out",
	"STRIPE_COSTS_DEFINE_WORD_DIVISOR":                "stripe.costs.define-word.divisor",
	"STRIPE_QUOTA_DICTIONARY_LOOKUP_DAILY_FREE":       "stripe.quota.dictionary-lookup-daily-free",
	"STRIPE_QUOTA_DICTIONARY_LOOKUP_DAILY_SUBSCRIBED": "stripe.quota.dictionary-lookup-daily-subscribed",
	"STRIPE_WEBHOOK_POLL_INTERVAL":                    "stripe.webhook.poll-interval",
	"STRIPE_WEBHOOK_LEASE_DURATION":                   "stripe.webhook.lease-duration",
	"STRIPE_WEBHOOK_OPERATION_TIMEOUT":                "stripe.webhook.operation-timeout",
	"STRIPE_WEBHOOK_BACKOFF_MIN":                      "stripe.webhook.backoff-min",
	"STRIPE_WEBHOOK_BACKOFF_MAX":                      "stripe.webhook.backoff-max",
	"STRIPE_WEBHOOK_DEPENDENCY_WAIT_DEADLINE":         "stripe.webhook.dependency-wait-deadline",
	"STRIPE_WEBHOOK_NOTIFICATION_POLL_INTERVAL":       "stripe.webhook.notification-poll-interval",
	"STRIPE_WEBHOOK_NOTIFICATION_TIMEOUT":             "stripe.webhook.notification-timeout",
	"STRIPE_WEBHOOK_NOTIFICATION_LEASE_DURATION":      "stripe.webhook.notification-lease-duration",
	"AI_WORD_MIN_QUALITY":                             "ai-word.min-quality",
	"AI_WORD_CALLS_PER_MINUTE":                        "ai-word.calls-per-minute",
	"AI_WORD_CALLS_PER_DAY":                           "ai-word.calls-per-day",
	"AI_WORD_CACHE_WRITES_PER_DAY":                    "ai-word.cache-writes-per-day",
	"AI_WORD_CALL_TIMEOUT":                            "ai-word.call-timeout",
	"CREDITS_TRIAL_AMOUNT":                            "credits.trial.amount",
	"CREDITS_TRIAL_TTL_DAYS":                          "credits.trial.ttl-days",
	"CREDITS_TRIAL_CALLS_PER_MINUTE":                  "credits.trial.calls-per-minute",
	"CREDITS_TRIAL_CALLS_PER_DAY":                     "credits.trial.calls-per-day",
	"CREDITS_LOW_BALANCE_THRESHOLD":                   "credits.low-balance-threshold",
	"CREDITS_REFERRAL_INVITEE_BONUS":                  "credits.referral.invitee-bonus",
	"CREDITS_REFERRAL_INVITEE_TTL_DAYS":               "credits.referral.invitee-ttl-days",
	"CREDITS_REFERRAL_REFERRER_REWARD_SUBSCRIPTION":   "credits.referral.referrer-reward-subscription",
	"CREDITS_REFERRAL_REFERRER_REWARD_TOPUP_PERCENT":  "credits.referral.referrer-reward-topup-percent",
	"CREDITS_REFERRAL_REWARD_DELAY_DAYS":              "credits.referral.reward-delay-days",
	"CREDITS_REFERRAL_CLAIM_WINDOW_HOURS":             "credits.referral.claim-window-hours",
	"STATS_INGEST_MAX_WORDS_PER_REPORT":               "stats.ingest.max-words-per-report",
	"STATS_INGEST_LOG_TTL_DAYS":                       "stats.ingest.log-ttl-days",
	"STATS_LOOKUP_EVENTS_RETENTION_DAYS":              "stats.lookup-events.retention-days",
	"READING_POSITIONS_ENABLED":                       "reading-positions-enabled",
	"USER_LAST_LOGIN_UPDATE_INTERVAL":                 "user.last-login-update-interval",
	"RATE_LIMIT_REQUESTS_PER_SECOND":                  "rate-limit.requests-per-second",
	"RATE_LIMIT_BURST":                                "rate-limit.burst",
	"FEEDBACK_DAILY_LIMIT":                            "feedback.daily-limit",
	"REVIEW_FREE_DAILY_LIMIT":                         "review.free-daily-limit",
	"ANONYMOUS_LOOKUP_ENABLED":                        "anonymous-lookup.enabled",
	"ANONYMOUS_LOOKUP_DEVICE_DAILY_LIMIT":             "anonymous-lookup.device-daily-limit",
	"ANONYMOUS_LOOKUP_IP_DAILY_LIMIT":                 "anonymous-lookup.ip-daily-limit",
	"ANONYMOUS_LOOKUP_CLIENT_IP_HEADER":               "anonymous-lookup.client-ip-header",
	"OPS_STATS_TOKEN":                                 "ops.stats-token",
}

// TestEnvVarsPopulateTheirFields sets each env var to a value no default has
// and checks it reaches its field. 7 is a valid port; the lookup event
// retention, the other int with a range rule, gets 42. The Clerk issuer must
// be a URL and the secret key needs a known (sk_test_) prefix. A webhook
// lease must outlast its 30s timeout, so it gets 7m.
func TestEnvVarsPopulateTheirFields(t *testing.T) {
	for env, key := range envVars {
		t.Run(env, func(t *testing.T) {
			isolate(t)
			field := fieldByKey(t, reflect.TypeOf(Config{}), key)

			var value string
			var want any
			switch key {
			case "auth-provider":
				value, want = "clerk", "clerk"
			case "account.registration-apps":
				value = `[{"provider":"logto","app":"web","issuer":"https://logto.example.test","deployment":"test"}]`
				want = []RegistrationApp{{Provider: "logto", App: "web", Issuer: "https://logto.example.test", Deployment: "test"}}
			case "account.trial-identity-mode":
				value, want = "email", "email"
			case "account.provisioning-mode":
				value, want = "explicit-only", "explicit-only"
			case "stats.lookup-events.retention-days":
				value, want = "42", 42
			case "anonymous-lookup.enabled":
				// On by default, so the value no default has is false.
				value, want = "false", false
			case "clerk.issuer":
				value = "https://from-clerk-issuer.clerk.accounts.dev"
				want = value
			case "oidc.issuer":
				// A foreign issuer needs its own JWKS URL.
				value = "https://from-oidc-issuer.example"
				want = value
				t.Setenv("OIDC_JWKS_URL", value+"/jwks")
			case "oidc.allowed-signing-algorithms":
				value, want = "ES384 RS256", []string{"ES384", "RS256"}
			case "clerk.secret-key":
				value = "sk_test_from-" + env
				want = Secret(value)
			case "logto-management.client-id", "logto-management.client-secret", "logto-management.resource":
				t.Setenv("AUTH_PROVIDER", "logto")
				t.Setenv("OIDC_ISSUER", "https://logto.example/oidc")
				t.Setenv("OIDC_JWKS_URL", "https://logto.example/oidc/jwks")
				t.Setenv("OIDC_AUDIENCE", "https://api.example")
				t.Setenv("OIDC_ALLOWED_SIGNING_ALGORITHMS", "ES384")
				t.Setenv("OIDC_AUTHORIZED_PARTIES", "app-id")
				t.Setenv("OIDC_AUTHORIZED_PARTY_CLAIM", "client_id")
				t.Setenv("ACCOUNT_EMAIL_HMAC_KEY", "test-hmac")
				t.Setenv("LOGTO_MANAGEMENT_CLIENT_ID", "m2m-id")
				t.Setenv("LOGTO_MANAGEMENT_CLIENT_SECRET", "m2m-secret")
				t.Setenv("LOGTO_MANAGEMENT_RESOURCE", "https://default.logto.app/api")
				if key == "logto-management.resource" {
					value, want = "https://custom.logto.app/api", "https://custom.logto.app/api"
				} else {
					value, want = testValue(t, key, field.Type, env)
				}
			case "stripe.webhook.lease-duration", "stripe.webhook.notification-lease-duration":
				value, want = "7m", 7*time.Minute
			default:
				value, want = testValue(t, key, field.Type, env)
			}
			if strings.HasPrefix(key, "stripe.costs.") {
				for boundEnv, boundKey := range envVars {
					if strings.HasPrefix(boundKey, key[:strings.LastIndex(key, ".")+1]) {
						t.Setenv(boundEnv, "7")
					}
				}
			}
			t.Setenv(env, value)

			cfg := loadDefaults(t)
			got := valueByKey(t, reflect.ValueOf(*cfg), key).Interface()
			if !reflect.DeepEqual(got, want) {
				t.Errorf("%s=%q: %s = %#v, want %#v", env, value, key, got, want)
			}
		})
	}
}

// testValue is a value no default has for a field of type typ.
func testValue(t *testing.T, key string, typ reflect.Type, env string) (value string, want any) {
	t.Helper()
	switch typ {
	case reflect.TypeOf(""):
		return "from-" + env, "from-" + env
	case reflect.TypeOf(Secret("")):
		return "from-" + env, Secret("from-" + env)
	case reflect.TypeOf(0), reflect.TypeOf(int64(0)):
		return "7", reflect.ValueOf(7).Convert(typ).Interface()
	case reflect.TypeOf(0.0):
		return "7.5", 7.5
	case reflect.TypeOf(false):
		return "true", true
	case reflect.TypeOf(time.Duration(0)):
		return "7s", 7 * time.Second
	case reflect.TypeOf([]string{}):
		return "a b", []string{"a", "b"}
	}
	t.Fatalf("no test value for %s (%s)", key, typ)
	return "", nil
}

// fileOnlyKeys are the fields that deliberately have no env var.
var fileOnlyKeys = map[string]bool{
	// Stripe lookup_keys are the same in every deployment; the defaults suffice.
	"stripe.price.pro":                  true,
	"stripe.price.pro-plus":             true,
	"stripe.price.max":                  true,
	"stripe.price.credits-topup-small":  true,
	"stripe.price.credits-topup-medium": true,
	"stripe.price.credits-topup-large":  true,
}

// TestEveryFieldHasAnEnvVar: the image ships no config.toml, so a field with
// no env var is stuck at its default in k8s -- the stripe.credits.* incident.
// A new field needs a binding in envBindings (and a row in envVars), or an
// entry in fileOnlyKeys saying why not.
func TestEveryFieldHasAnEnvVar(t *testing.T) {
	bound := map[string]bool{}
	for _, key := range envVars {
		bound[key] = true
	}
	for _, key := range leafKeys(reflect.TypeOf(Config{}), "") {
		if !bound[key] && !fileOnlyKeys[key] {
			t.Errorf("%s has no environment variable", key)
		}
	}
}

// TestListEnvVarsSplitOnWhitespace: both deployments set these
// space-separated. Split on commas (viper's default), Clerk would reject every
// signed-in request's azp (401).
func TestListEnvVarsSplitOnWhitespace(t *testing.T) {
	isolate(t)
	t.Setenv("CLERK_AUTHORIZED_PARTIES", "https://enx.wiloon.lab  chrome-extension://abc")
	t.Setenv("ADMIN_AUTH_SUBJECTS", "user_1 user_2")

	cfg := loadDefaults(t)
	if got, want := cfg.Clerk.AuthorizedParties, []string{"https://enx.wiloon.lab", "chrome-extension://abc"}; !reflect.DeepEqual(got, want) {
		t.Errorf("clerk.authorized-parties = %q, want %q", got, want)
	}
	if got, want := cfg.Admin.AuthSubjects, []string{"user_1", "user_2"}; !reflect.DeepEqual(got, want) {
		t.Errorf("admin.auth-subjects = %q, want %q", got, want)
	}
}

func TestListInTOMLIsAnArray(t *testing.T) {
	isolate(t)
	path := writeTOML(t, `[clerk]
authorized-parties = ["https://a.example", "https://b.example"]
`)
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if got, want := cfg.Clerk.AuthorizedParties, []string{"https://a.example", "https://b.example"}; !reflect.DeepEqual(got, want) {
		t.Errorf("clerk.authorized-parties = %q, want %q", got, want)
	}
}

func TestEnvOverridesFile(t *testing.T) {
	isolate(t)
	path := writeTOML(t, "[enx]\nport = 9000\n")
	t.Setenv("ENX_PORT", "9001")

	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Enx.Port != 9001 {
		t.Errorf("enx.port = %d, want 9001 (env beats file)", cfg.Enx.Port)
	}
	if cfg.File != path {
		t.Errorf("File = %q, want %q", cfg.File, path)
	}
}

// The repo's own config.toml must load: it is what `task dev` and the
// enx-chrome e2e run with.
func TestRepoConfigTOMLLoads(t *testing.T) {
	repoConfig, err := filepath.Abs("../config.toml")
	if err != nil {
		t.Fatal(err)
	}
	isolate(t)
	if _, err := Load(repoConfig); err != nil {
		t.Fatalf("Load(config.toml): %v", err)
	}
}

func TestLoadSearchFindsConfigInWorkingDirectory(t *testing.T) {
	isolate(t)
	if err := os.WriteFile("config.toml", []byte("[enx]\nport = 9002\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load("")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Enx.Port != 9002 {
		t.Errorf("enx.port = %d, want 9002", cfg.Enx.Port)
	}
}

func TestLoadAccountProvisioningMode(t *testing.T) {
	for _, tc := range []struct {
		name, toml, env, want string
	}{
		{name: "unset", want: "legacy"},
		{name: "TOML legacy", toml: "legacy", want: "legacy"},
		{name: "TOML explicit-only", toml: "explicit-only", want: "explicit-only"},
		{name: "environment legacy", env: "legacy", want: "legacy"},
		{name: "environment explicit-only", env: "explicit-only", want: "explicit-only"},
		{name: "environment overrides TOML", toml: "explicit-only", env: "legacy", want: "legacy"},
		{name: "invalid TOML", toml: "unknown"},
		{name: "invalid environment", env: "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolate(t)
			if tc.env != "" {
				t.Setenv("ACCOUNT_PROVISIONING_MODE", tc.env)
			}
			var path string
			if tc.toml != "" {
				path = writeTOML(t, fmt.Sprintf("[account]\nprovisioning-mode = %q\n", tc.toml))
			}
			cfg, err := Load(path)
			if tc.want == "" {
				if err == nil || !strings.Contains(err.Error(), "account.provisioning-mode must be legacy or explicit-only") {
					t.Fatalf("Load invalid provisioning mode: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got := cfg.Account.ProvisioningMode; got != tc.want {
				t.Errorf("provisioning mode = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestLoadRejects(t *testing.T) {
	cases := []struct {
		name    string
		env     map[string]string
		toml    string
		wantErr string
	}{
		{
			name:    "unknown key in the config file",
			toml:    "[enx]\nprot = 8091\n",
			wantErr: "prot",
		},
		{
			name:    "unknown section in the config file",
			toml:    "[mysql]\naddress = \"db:3306\"\n",
			wantErr: "mysql",
		},
		{
			name:    "key from another provider's shape",
			toml:    "[sentence-translate.kimi]\ngroup-id = \"g\"\n",
			wantErr: "group-id",
		},
		{
			// koanf keeps key case; viper folded "Port" onto "port".
			name:    "key in another case",
			toml:    "[enx]\nPort = 8091\n",
			wantErr: "Port",
		},
		{
			name:    "malformed duration",
			env:     map[string]string{"SENTENCE_TRANSLATE_REQUEST_TIMEOUT": "abc"},
			wantErr: "request-timeout",
		},
		{
			name:    "malformed number",
			env:     map[string]string{"STRIPE_CREDITS_TOPUP_SMALL": "lots"},
			wantErr: "topup-small",
		},
		{
			name:    "zero request timeout",
			env:     map[string]string{"SENTENCE_TRANSLATE_REQUEST_TIMEOUT": "0s"},
			wantErr: "sentence-translate.request-timeout must be positive",
		},
		{
			name:    "zero max words per report",
			env:     map[string]string{"STATS_INGEST_MAX_WORDS_PER_REPORT": "0"},
			wantErr: "stats.ingest.max-words-per-report must be positive",
		},
		{
			name:    "zero ingest log TTL",
			env:     map[string]string{"STATS_INGEST_LOG_TTL_DAYS": "0"},
			wantErr: "stats.ingest.log-ttl-days must be positive",
		},
		{
			name:    "zero last-login update interval",
			env:     map[string]string{"USER_LAST_LOGIN_UPDATE_INTERVAL": "0s"},
			wantErr: "user.last-login-update-interval must be positive",
		},
		{
			name:    "negative last-login update interval",
			env:     map[string]string{"USER_LAST_LOGIN_UPDATE_INTERVAL": "-5m"},
			wantErr: "user.last-login-update-interval must be positive",
		},
		{
			name:    "negative credit grant",
			env:     map[string]string{"STRIPE_CREDITS_SUBSCRIPTION_MAX": "-1"},
			wantErr: "stripe.credits.subscription-max must not be negative",
		},
		{
			name:    "negative token price",
			env:     map[string]string{"STRIPE_COSTS_DEFINE_WORD_DIVISOR": "-3000"},
			wantErr: "stripe.costs.define-word.divisor must not be negative",
		},
		{
			name:    "negative AI word call timeout",
			env:     map[string]string{"AI_WORD_CALL_TIMEOUT": "-1s"},
			wantErr: "ai-word.call-timeout must not be negative",
		},
		{
			name:    "negative request rate limit",
			env:     map[string]string{"RATE_LIMIT_REQUESTS_PER_SECOND": "-1"},
			wantErr: "rate-limit.requests-per-second must not be negative",
		},
		{
			name:    "rate limit on with an empty bucket",
			env:     map[string]string{"RATE_LIMIT_BURST": "0"},
			wantErr: "rate-limit.burst must be positive",
		},
		{
			name:    "zero daily feedback limit",
			env:     map[string]string{"FEEDBACK_DAILY_LIMIT": "0"},
			wantErr: "feedback.daily-limit must be positive",
		},
		{
			name:    "negative daily feedback limit",
			env:     map[string]string{"FEEDBACK_DAILY_LIMIT": "-5"},
			wantErr: "feedback.daily-limit must be positive",
		},
		{
			name:    "zero free review limit",
			env:     map[string]string{"REVIEW_FREE_DAILY_LIMIT": "0"},
			wantErr: "review.free-daily-limit must be positive",
		},
		{
			name:    "negative free review limit",
			env:     map[string]string{"REVIEW_FREE_DAILY_LIMIT": "-1"},
			wantErr: "review.free-daily-limit must be positive",
		},
		{
			name:    "zero anonymous device daily limit",
			env:     map[string]string{"ANONYMOUS_LOOKUP_DEVICE_DAILY_LIMIT": "0"},
			wantErr: "anonymous-lookup.device-daily-limit must be positive",
		},
		{
			name:    "negative anonymous IP daily limit",
			env:     map[string]string{"ANONYMOUS_LOOKUP_IP_DAILY_LIMIT": "-1"},
			wantErr: "anonymous-lookup.ip-daily-limit must be positive",
		},
		{
			name:    "AI word quality above 10",
			env:     map[string]string{"AI_WORD_MIN_QUALITY": "11"},
			wantErr: "ai-word.min-quality",
		},
		{
			name:    "lookup event retention below the 31 days WAU/MAU need",
			env:     map[string]string{"STATS_LOOKUP_EVENTS_RETENTION_DAYS": "30"},
			wantErr: "stats.lookup-events.retention-days",
		},
		{
			name:    "lookup event retention above the privacy policy's 100 days",
			env:     map[string]string{"STATS_LOOKUP_EVENTS_RETENTION_DAYS": "101"},
			wantErr: "stats.lookup-events.retention-days",
		},
		{
			name:    "zero free lookup ceiling",
			env:     map[string]string{"STRIPE_QUOTA_DICTIONARY_LOOKUP_DAILY_FREE": "0"},
			wantErr: "stripe.quota.dictionary-lookup-daily-free must be positive",
		},
		{
			name:    "zero subscribed lookup ceiling",
			env:     map[string]string{"STRIPE_QUOTA_DICTIONARY_LOOKUP_DAILY_SUBSCRIBED": "0"},
			wantErr: "stripe.quota.dictionary-lookup-daily-subscribed must be positive",
		},
		{
			name:    "zero webhook poll interval",
			env:     map[string]string{"STRIPE_WEBHOOK_POLL_INTERVAL": "0s"},
			wantErr: "stripe.webhook.poll-interval must be positive",
		},
		{
			name:    "negative dependency wait deadline",
			env:     map[string]string{"STRIPE_WEBHOOK_DEPENDENCY_WAIT_DEADLINE": "-1h"},
			wantErr: "stripe.webhook.dependency-wait-deadline must be positive",
		},
		{
			name:    "zero notification poll interval",
			env:     map[string]string{"STRIPE_WEBHOOK_NOTIFICATION_POLL_INTERVAL": "0s"},
			wantErr: "stripe.webhook.notification-poll-interval must be positive",
		},
		{
			name:    "webhook backoff minimum above its maximum",
			env:     map[string]string{"STRIPE_WEBHOOK_BACKOFF_MIN": "20m"},
			wantErr: "stripe.webhook.backoff-min must not exceed stripe.webhook.backoff-max",
		},
		{
			name:    "webhook operation timeout as long as its lease",
			env:     map[string]string{"STRIPE_WEBHOOK_OPERATION_TIMEOUT": "2m"},
			wantErr: "stripe.webhook.operation-timeout must be shorter than stripe.webhook.lease-duration",
		},
		{
			name:    "notification timeout longer than its lease",
			env:     map[string]string{"STRIPE_WEBHOOK_NOTIFICATION_LEASE_DURATION": "10s"},
			wantErr: "stripe.webhook.notification-timeout must be shorter than stripe.webhook.notification-lease-duration",
		},
		{
			name:    "the superseded single-tier quota key",
			toml:    "[stripe.quota]\ndictionary-lookup-daily = 50\n",
			wantErr: "dictionary-lookup-daily",
		},
		{
			name:    "negative low-balance threshold",
			env:     map[string]string{"CREDITS_LOW_BALANCE_THRESHOLD": "-1"},
			wantErr: "credits.low-balance-threshold must not be negative",
		},
		{
			name:    "negative referral bonus",
			env:     map[string]string{"CREDITS_REFERRAL_INVITEE_BONUS": "-1"},
			wantErr: "credits.referral.invitee-bonus must not be negative",
		},
		{
			name:    "negative referral claim window",
			env:     map[string]string{"CREDITS_REFERRAL_CLAIM_WINDOW_HOURS": "-1"},
			wantErr: "credits.referral.claim-window-hours must not be negative",
		},
		{
			name:    "referral top-up reward above 100 percent",
			env:     map[string]string{"CREDITS_REFERRAL_REFERRER_REWARD_TOPUP_PERCENT": "101"},
			wantErr: "credits.referral.referrer-reward-topup-percent",
		},
		{
			name:    "port out of range",
			env:     map[string]string{"ENX_PORT": "70000"},
			wantErr: "enx.port",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			isolate(t)
			for k, v := range c.env {
				t.Setenv(k, v)
			}
			path := ""
			if c.toml != "" {
				path = writeTOML(t, c.toml)
			}
			_, err := Load(path)
			if err == nil {
				t.Fatalf("Load succeeded, want an error mentioning %q", c.wantErr)
			}
			if !strings.Contains(err.Error(), c.wantErr) {
				t.Errorf("error = %v, want it to mention %q", err, c.wantErr)
			}
		})
	}
}

func TestLoadReportsEveryProblemAtOnce(t *testing.T) {
	isolate(t)
	t.Setenv("STATS_INGEST_LOG_TTL_DAYS", "0")
	t.Setenv("CREDITS_TRIAL_AMOUNT", "-1")

	_, err := Load("")
	if err == nil {
		t.Fatal("Load succeeded, want an error")
	}
	for _, want := range []string{"stats.ingest.log-ttl-days", "credits.trial.amount"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error = %v, want it to mention %s", err, want)
		}
	}
}

func TestLoadMissingExplicitFileFails(t *testing.T) {
	isolate(t)
	if _, err := Load(filepath.Join(t.TempDir(), "nope.toml")); err == nil {
		t.Fatal("Load succeeded for a missing -c file, want an error")
	}
}

func TestLoadUnparseableSearchedFileFails(t *testing.T) {
	isolate(t)
	if err := os.WriteFile("config.toml", []byte("[enx\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(""); err == nil {
		t.Fatal("Load succeeded for a broken config.toml, want an error")
	}
}

// Zeros that mean something must still load: Stripe credits and costs at 0
// are "not configured, fail closed", and 0 switches the trial, the AI word
// ceilings and the request rate limit off. Lookup quotas are not among them (ADR-059 Decision 6).
func TestLoadAcceptsIntentionalZeros(t *testing.T) {
	isolate(t)
	for env, key := range envVars {
		if strings.HasPrefix(key, "stripe.credits.") || strings.HasPrefix(key, "stripe.costs.") ||
			strings.HasPrefix(key, "credits.trial.") || strings.HasPrefix(key, "credits.referral.") ||
			key == "credits.low-balance-threshold" ||
			strings.HasPrefix(key, "ai-word.") ||
			key == "rate-limit.requests-per-second" {
			t.Setenv(env, "0")
		}
	}
	if _, err := Load(""); err != nil {
		t.Fatalf("Load: %v", err)
	}
}

// leafKeys lists the dotted config key of every non-struct field.
func leafKeys(typ reflect.Type, prefix string) []string {
	var keys []string
	for i := 0; i < typ.NumField(); i++ {
		f := typ.Field(i)
		tag := f.Tag.Get("mapstructure")
		if tag == "" || tag == "-" {
			continue
		}
		key := prefix + tag
		if f.Type.Kind() == reflect.Struct && f.Type != reflect.TypeOf(time.Duration(0)) {
			keys = append(keys, leafKeys(f.Type, key+".")...)
		} else {
			keys = append(keys, key)
		}
	}
	return keys
}

func fieldByKey(t *testing.T, typ reflect.Type, key string) reflect.StructField {
	t.Helper()
	var field reflect.StructField
	for _, part := range strings.Split(key, ".") {
		found := false
		for i := 0; i < typ.NumField(); i++ {
			if typ.Field(i).Tag.Get("mapstructure") == part {
				field, typ, found = typ.Field(i), typ.Field(i).Type, true
				break
			}
		}
		if !found {
			t.Fatalf("Config has no field for key %s", key)
		}
	}
	return field
}

func valueByKey(t *testing.T, v reflect.Value, key string) reflect.Value {
	t.Helper()
	for _, part := range strings.Split(key, ".") {
		found := false
		for i := 0; i < v.NumField(); i++ {
			if v.Type().Field(i).Tag.Get("mapstructure") == part {
				v, found = v.Field(i), true
				break
			}
		}
		if !found {
			t.Fatalf("Config has no field for key %s", key)
		}
	}
	return v
}

func TestStatsIngestLogTTL(t *testing.T) {
	if got := (StatsIngest{LogTTLDays: 7}).LogTTL(); got != 7*24*time.Hour {
		t.Errorf("LogTTL() = %v, want 168h", got)
	}
}

func TestStripeLookupsByPlanAndTier(t *testing.T) {
	price := StripePrice{Pro: "p", ProPlus: "pp", Max: "m", CreditsTopupSmall: "s", CreditsTopupMedium: "md", CreditsTopupLarge: "l"}
	credits := StripeCredits{SubscriptionPro: 1, SubscriptionProPlus: 2, SubscriptionMax: 3, TopupSmall: 4, TopupMedium: 5, TopupLarge: 6}

	for plan, want := range map[string]struct {
		key     string
		credits int64
	}{"pro": {"p", 1}, "pro-plus": {"pp", 2}, "max": {"m", 3}} {
		if got := price.Subscription(plan); got != want.key {
			t.Errorf("Subscription(%q) = %q, want %q", plan, got, want.key)
		}
		if got := credits.Subscription(plan); got != want.credits {
			t.Errorf("credits.Subscription(%q) = %d, want %d", plan, got, want.credits)
		}
		if got := price.SubscriptionPlans()[plan]; got != want.key {
			t.Errorf("SubscriptionPlans()[%q] = %q, want %q", plan, got, want.key)
		}
	}
	for tier, want := range map[string]struct {
		key     string
		credits int64
	}{"small": {"s", 4}, "medium": {"md", 5}, "large": {"l", 6}} {
		if got := price.Topup(tier); got != want.key {
			t.Errorf("Topup(%q) = %q, want %q", tier, got, want.key)
		}
		if got := credits.Topup(tier); got != want.credits {
			t.Errorf("credits.Topup(%q) = %d, want %d", tier, got, want.credits)
		}
	}
}

// An unknown plan or tier resolves to nothing, as the dynamic viper key did:
// an empty lookup_key and 0 credits, both of which the callers reject.
func TestStripeLookupsRejectUnknownPlanOrTier(t *testing.T) {
	price := Default().Stripe.Price
	credits := StripeCredits{SubscriptionPro: 1, TopupSmall: 1}
	for _, name := range []string{"", "free", "PRO", "pro ", "credits-topup-small", "topup-small"} {
		if got := price.Subscription(name); got != "" {
			t.Errorf("Subscription(%q) = %q, want empty", name, got)
		}
		if got := price.Topup(name); got != "" {
			t.Errorf("Topup(%q) = %q, want empty", name, got)
		}
		if got := credits.Subscription(name); got != 0 {
			t.Errorf("credits.Subscription(%q) = %d, want 0", name, got)
		}
		if got := credits.Topup(name); got != 0 {
			t.Errorf("credits.Topup(%q) = %d, want 0", name, got)
		}
	}
}

func TestSecretIsRedactedWhenPrintedOrEncoded(t *testing.T) {
	const key = "sk_live_should_never_be_logged"
	cfg := Default()
	cfg.Stripe.SecretKey = key
	cfg.Stripe.WebhookSecret = key
	cfg.Resend.APIKey = key
	cfg.SentenceTranslate.DeepSeek.APIKey = key
	cfg.SentenceTranslate.MiniMax.APIKey = key

	asJSON, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	for name, out := range map[string]string{
		"%v":   fmt.Sprintf("%v", cfg),
		"%+v":  fmt.Sprintf("%+v", *cfg),
		"%#v":  fmt.Sprintf("%#v", *cfg),
		"%s":   fmt.Sprintf("%s", cfg.Stripe.SecretKey), //nolint:staticcheck // S1025: the test checks that the %s verb redacts a Secret
		"json": string(asJSON),
	} {
		if strings.Contains(out, key) {
			t.Errorf("%s leaks the secret: %s", name, out)
		}
		if !strings.Contains(out, "[redacted]") {
			t.Errorf("%s does not show the secret as [redacted]: %s", name, out)
		}
	}
}

func TestSecretRevealAndEmpty(t *testing.T) {
	if got := Secret("k").Reveal(); got != "k" {
		t.Errorf("Reveal() = %q, want k", got)
	}
	// An unset secret prints as empty, so "is it configured?" stays readable.
	if got := fmt.Sprint(Secret("")); got != "" {
		t.Errorf("empty secret prints as %q, want empty", got)
	}
}

func TestLoadDefaultTokenPrice(t *testing.T) {
	isolate(t)
	cfg, err := Load(writeTOML(t, "[stripe.costs.default]\nweight-in=1\nweight-out=3\ndivisor=3000\n"))
	if err != nil {
		t.Fatal(err)
	}
	want := TokenPrice{1, 3, 3000}
	for name, got := range map[string]TokenPrice{"translate": cfg.Stripe.Costs.Translate, "rephrase": cfg.Stripe.Costs.Rephrase, "define-word": cfg.Stripe.Costs.DefineWord} {
		if got != want {
			t.Errorf("%s = %+v, want %+v", name, got, want)
		}
	}
}

func TestLoadTokenPriceResolution(t *testing.T) {
	const base = "[stripe.costs.default]\nweight-in=1\nweight-out=3\ndivisor=3000\n"
	const complete = "[stripe.costs.translate]\nweight-in=2\nweight-out=4\ndivisor=6000\n"
	rate := TokenPrice{1, 3, 3000}
	for _, tt := range []struct {
		name, file        string
		env               map[string]string
		translate, others TokenPrice
	}{
		{name: "default env", env: map[string]string{"STRIPE_COSTS_DEFAULT_WEIGHT_IN": "1", "STRIPE_COSTS_DEFAULT_WEIGHT_OUT": "3", "STRIPE_COSTS_DEFAULT_DIVISOR": "3000"}, translate: rate, others: rate},
		{name: "feature override", file: base + complete, translate: TokenPrice{2, 4, 6000}, others: rate},
		{name: "zero input weight", file: base + "[stripe.costs.translate]\nweight-in=0\nweight-out=3\ndivisor=3000", translate: TokenPrice{0, 3, 3000}, others: rate},
		{name: "one key", file: base + "[stripe.costs.translate]\ndivisor=3000", others: rate},
		{name: "two keys cannot be priced", file: base + "[stripe.costs.translate]\nweight-out=3\ndivisor=3000", others: rate},
		{name: "explicit zeros", file: base + "[stripe.costs.translate]\nweight-in=0\nweight-out=0\ndivisor=0", others: rate},
		{name: "env zeros", file: base, env: map[string]string{"STRIPE_COSTS_TRANSLATE_WEIGHT_IN": "0", "STRIPE_COSTS_TRANSLATE_WEIGHT_OUT": "0", "STRIPE_COSTS_TRANSLATE_DIVISOR": "0"}, others: rate},
		{name: "incomplete default", file: "[stripe.costs.default]\nweight-out=3\ndivisor=3000"},
		{name: "neither set"},
		{name: "empty feature section", file: base + "[stripe.costs.translate]\n", translate: rate, others: rate},
		{name: "empty env", file: base, env: map[string]string{"STRIPE_COSTS_TRANSLATE_DIVISOR": ""}, translate: rate, others: rate},
		{name: "env overrides file", file: base + complete, env: map[string]string{"STRIPE_COSTS_TRANSLATE_DIVISOR": "9000"}, translate: TokenPrice{2, 4, 9000}, others: rate},
		{name: "merged completeness", file: base + "[stripe.costs.translate]\nweight-out=4\ndivisor=6000", env: map[string]string{"STRIPE_COSTS_TRANSLATE_WEIGHT_IN": "2"}, translate: TokenPrice{2, 4, 6000}, others: rate},
	} {
		t.Run(tt.name, func(t *testing.T) {
			isolate(t)
			for key, value := range tt.env {
				t.Setenv(key, value)
			}
			cfg, err := Load(writeTOML(t, tt.file))
			if err != nil {
				t.Fatal(err)
			}
			for name, pair := range map[string][2]TokenPrice{"translate": {cfg.Stripe.Costs.Translate, tt.translate}, "rephrase": {cfg.Stripe.Costs.Rephrase, tt.others}, "define-word": {cfg.Stripe.Costs.DefineWord, tt.others}} {
				if pair[0] != pair[1] {
					t.Errorf("%s = %+v, want %+v", name, pair[0], pair[1])
				}
			}
		})
	}
}

func TestLoadValidatesTokenPricesBeforeResolution(t *testing.T) {
	const base = "[stripe.costs.default]\nweight-in=1\nweight-out=3\ndivisor=3000\n"
	for _, tt := range []struct{ name, file, key string }{
		{"incomplete feature", base + "[stripe.costs.translate]\nweight-in=-1", "translate.weight-in"},
		{"incomplete default", "[stripe.costs.default]\ndivisor=-1", "default.divisor"},
		{"unused default", "[stripe.costs.default]\nweight-in=-1\nweight-out=3\ndivisor=3000\n" + "[stripe.costs.translate]\nweight-in=1\nweight-out=3\ndivisor=3000\n[stripe.costs.rephrase]\nweight-in=1\nweight-out=3\ndivisor=3000\n[stripe.costs.define-word]\nweight-in=1\nweight-out=3\ndivisor=3000", "default.weight-in"},
		{"complete feature", base + "[stripe.costs.translate]\nweight-in=1\nweight-out=-3\ndivisor=3000", "translate.weight-out"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			isolate(t)
			_, err := Load(writeTOML(t, tt.file))
			want := "stripe.costs." + tt.key + " must not be negative"
			if err == nil || !strings.Contains(err.Error(), want) {
				t.Fatalf("error = %v, want %s", err, want)
			}
		})
	}
}

func TestDefaultTokenPricesFailClosed(t *testing.T) {
	cfg := Default()
	for name, price := range map[string]TokenPrice{"translate": cfg.Stripe.Costs.Translate, "rephrase": cfg.Stripe.Costs.Rephrase, "define-word": cfg.Stripe.Costs.DefineWord} {
		if price != (TokenPrice{}) {
			t.Errorf("%s = %+v, want zero", name, price)
		}
	}
}
