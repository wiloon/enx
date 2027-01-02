package config

import (
	"reflect"
	"strconv"
	"strings"
	"testing"
)

const clerkIssuer = "https://enx.clerk.accounts.dev"

func TestOIDCDefaultsFollowClerk(t *testing.T) {
	isolate(t)
	t.Setenv("CLERK_ISSUER", clerkIssuer)
	t.Setenv("CLERK_AUTHORIZED_PARTIES", "https://enx.wiloon.lab chrome-extension://abc")

	cfg := loadDefaults(t)
	want := OIDC{
		Issuer:                   clerkIssuer,
		JWKSURL:                  clerkIssuer + "/.well-known/jwks.json",
		AuthorizedParties:        []string{"https://enx.wiloon.lab", "chrome-extension://abc"},
		AuthorizedPartyClaim:     "azp",
		AllowedSigningAlgorithms: []string{"RS256"},
		SubjectClaim:             "sub",
		EmailClaim:               "email",
		NameClaim:                "name",
		ImageURLClaim:            "image_url",
	}
	if !reflect.DeepEqual(cfg.OIDC, want) {
		t.Errorf("OIDC = %+v, want %+v", cfg.OIDC, want)
	}
}

func TestOIDCDefaultJWKSURLUsesClerkOverride(t *testing.T) {
	isolate(t)
	t.Setenv("CLERK_ISSUER", clerkIssuer)
	t.Setenv("CLERK_JWKS_URL", "https://jwks.test/keys")

	if got := loadDefaults(t).OIDC.JWKSURL; got != "https://jwks.test/keys" {
		t.Errorf("OIDC.JWKSURL = %q, want the Clerk override", got)
	}
}

func TestOIDCOtherIssuerNeedsItsOwnJWKSURL(t *testing.T) {
	isolate(t)
	t.Setenv("CLERK_ISSUER", clerkIssuer)
	t.Setenv("OIDC_ISSUER", "https://logto.example/oidc")

	if _, err := Load(""); err == nil || !strings.Contains(err.Error(), "oidc.jwks-url") {
		t.Fatalf("Load error = %v, want one naming oidc.jwks-url", err)
	}

	t.Setenv("OIDC_JWKS_URL", "https://logto.example/oidc/jwks")
	cfg := loadDefaults(t)
	if cfg.OIDC.Issuer != "https://logto.example/oidc" || cfg.OIDC.JWKSURL != "https://logto.example/oidc/jwks" {
		t.Errorf("OIDC issuer/jwks = %q / %q", cfg.OIDC.Issuer, cfg.OIDC.JWKSURL)
	}
}

func TestOIDCPartiesOverrideLeavesClerkListAlone(t *testing.T) {
	isolate(t)
	t.Setenv("CLERK_ISSUER", clerkIssuer)
	t.Setenv("CLERK_AUTHORIZED_PARTIES", "https://enx.wiloon.lab")
	t.Setenv("OIDC_AUTHORIZED_PARTIES", "logto-app")

	cfg := loadDefaults(t)
	if !reflect.DeepEqual(cfg.OIDC.AuthorizedParties, []string{"logto-app"}) {
		t.Errorf("OIDC.AuthorizedParties = %q", cfg.OIDC.AuthorizedParties)
	}
	if !reflect.DeepEqual(cfg.Clerk.AuthorizedParties, []string{"https://enx.wiloon.lab"}) {
		t.Errorf("Clerk.AuthorizedParties = %q", cfg.Clerk.AuthorizedParties)
	}
}

func TestOIDCPartiesOverrideInTOMLRequiresAUsableEntry(t *testing.T) {
	isolate(t)
	t.Setenv("CLERK_AUTHORIZED_PARTIES", "https://enx.wiloon.lab")
	for name, parties := range map[string]string{
		"empty list":      `[]`,
		"empty entry":     `[""]`,
		"whitespace only": `["", "   "]`,
	} {
		t.Run(name, func(t *testing.T) {
			path := writeTOML(t, "[oidc]\nauthorized-parties = "+parties+"\n")
			if _, err := Load(path); err == nil || !strings.Contains(err.Error(), "oidc.authorized-parties") {
				t.Fatalf("Load error = %v, want one naming oidc.authorized-parties", err)
			}
		})
	}
}

func TestOIDCSigningAlgorithmsFromEnvAndTOML(t *testing.T) {
	isolate(t)
	t.Setenv("OIDC_ALLOWED_SIGNING_ALGORITHMS", "ES384 RS256")
	if got := loadDefaults(t).OIDC.AllowedSigningAlgorithms; !reflect.DeepEqual(got, []string{"ES384", "RS256"}) {
		t.Errorf("env algorithms = %q", got)
	}

	isolate(t)
	path := writeTOML(t, "[oidc]\nallowed-signing-algorithms = [\"ES384\"]\n")
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !reflect.DeepEqual(cfg.OIDC.AllowedSigningAlgorithms, []string{"ES384"}) {
		t.Errorf("toml algorithms = %q", cfg.OIDC.AllowedSigningAlgorithms)
	}
}

func TestOIDCExplicitlyEmptyAlgorithmEnvIsRejected(t *testing.T) {
	for _, value := range []string{"", "   "} {
		isolate(t)
		t.Setenv("OIDC_ALLOWED_SIGNING_ALGORITHMS", value)
		if _, err := Load(""); err == nil || !strings.Contains(err.Error(), "oidc.allowed-signing-algorithms") {
			t.Errorf("value %q: Load error = %v, want one naming oidc.allowed-signing-algorithms", value, err)
		}
	}
}

func TestValidateRejectsUnsafeSigningAlgorithms(t *testing.T) {
	for name, algs := range map[string][]string{
		"empty":   {},
		"HS256":   {"HS256"},
		"none":    {"none"},
		"unknown": {"RS999"},
		"mixed":   {"RS256", "HS512"},
	} {
		t.Run(name, func(t *testing.T) {
			cfg := Default()
			cfg.OIDC.AllowedSigningAlgorithms = algs
			if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "oidc.allowed-signing-algorithms") {
				t.Errorf("Validate() = %v, want an error naming oidc.allowed-signing-algorithms", err)
			}
		})
	}
	for _, alg := range []string{"RS256", "PS384", "ES384", "ES512"} {
		cfg := Default()
		cfg.OIDC.AllowedSigningAlgorithms = []string{alg}
		if err := cfg.Validate(); err != nil {
			t.Errorf("Validate() with %s = %v", alg, err)
		}
	}
}

func TestValidateRejectsEmptyOIDCClaimNames(t *testing.T) {
	for key, claim := range map[string]func(*OIDC) *string{
		"oidc.authorized-party-claim": func(o *OIDC) *string { return &o.AuthorizedPartyClaim },
		"oidc.subject-claim":          func(o *OIDC) *string { return &o.SubjectClaim },
		"oidc.email-claim":            func(o *OIDC) *string { return &o.EmailClaim },
		"oidc.name-claim":             func(o *OIDC) *string { return &o.NameClaim },
		"oidc.image-url-claim":        func(o *OIDC) *string { return &o.ImageURLClaim },
	} {
		t.Run(key, func(t *testing.T) {
			cfg := Default()
			*claim(&cfg.OIDC) = ""
			if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), key+" must not be empty") {
				t.Errorf("Validate() = %v, want an error naming %s", err, key)
			}
		})
	}
}

func TestLogtoConfiguration(t *testing.T) {
	isolate(t)
	t.Setenv("AUTH_PROVIDER", "logto")
	t.Setenv("CLERK_ISSUER", "invalid")
	t.Setenv("CLERK_SECRET_KEY", "invalid")
	settings := map[string]string{
		"OIDC_ISSUER":                     "https://logto.example/oidc",
		"OIDC_JWKS_URL":                   "https://logto.example/oidc/jwks",
		"OIDC_AUDIENCE":                   "https://api.example",
		"OIDC_ALLOWED_SIGNING_ALGORITHMS": "ES384",
		"OIDC_AUTHORIZED_PARTIES":         "app-id",
		"OIDC_AUTHORIZED_PARTY_CLAIM":     "client_id",
		"ACCOUNT_EMAIL_HMAC_KEY":          "test-hmac",
	}
	for key, value := range settings {
		t.Setenv(key, value)
	}
	loadDefaults(t)
	for _, tc := range []struct {
		mode, key string
		dev, ok   bool
	}{
		{"", "test-hmac", false, true},
		{"wechat", "", false, false},
		{"email", "test-hmac", false, false},
		{"development-email", "", false, false},
		{"development-email", "", true, true},
		{"unknown", "test-hmac", false, false},
	} {
		t.Run("trial_mode/"+tc.mode, func(t *testing.T) {
			t.Setenv("ACCOUNT_TRIAL_IDENTITY_MODE", tc.mode)
			t.Setenv("ACCOUNT_EMAIL_HMAC_KEY", tc.key)
			t.Setenv("ENX_DEV_MODE", strconv.FormatBool(tc.dev))
			if _, err := Load(""); (err == nil) != tc.ok {
				t.Fatalf("Load with trial identity mode %q: %v", tc.mode, err)
			}
		})
	}
	for key := range settings {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, "")
			if _, err := Load(""); err == nil {
				t.Fatal("accepted incomplete Logto configuration")
			}
		})
	}
}

func TestInvalidAuthProvider(t *testing.T) {
	isolate(t)
	for _, value := range []string{"", " ", "Clerk", "none"} {
		t.Setenv("AUTH_PROVIDER", value)
		if _, err := Load(""); err == nil {
			t.Fatalf("accepted provider %q", value)
		}
	}
}

func setLogtoBaseEnv(t *testing.T) {
	t.Helper()
	t.Setenv("AUTH_PROVIDER", "logto")
	t.Setenv("OIDC_ISSUER", "https://logto.example/oidc")
	t.Setenv("OIDC_JWKS_URL", "https://logto.example/oidc/jwks")
	t.Setenv("OIDC_AUDIENCE", "https://api.example")
	t.Setenv("OIDC_ALLOWED_SIGNING_ALGORITHMS", "ES384")
	t.Setenv("OIDC_AUTHORIZED_PARTIES", "app-id")
	t.Setenv("OIDC_AUTHORIZED_PARTY_CLAIM", "client_id")
	t.Setenv("ACCOUNT_EMAIL_HMAC_KEY", "test-hmac")
}

func TestLogtoManagementConfiguration(t *testing.T) {
	baseEnv := func(t *testing.T) {
		t.Helper()
		isolate(t)
		setLogtoBaseEnv(t)
	}

	t.Run("all set in wechat mode", func(t *testing.T) {
		baseEnv(t)
		t.Setenv("LOGTO_MANAGEMENT_CLIENT_ID", "m2m-id")
		t.Setenv("LOGTO_MANAGEMENT_CLIENT_SECRET", "m2m-secret")
		t.Setenv("LOGTO_MANAGEMENT_RESOURCE", "https://default.logto.app/api")
		cfg, err := Load("")
		if err != nil {
			t.Fatalf("Load: %v", err)
		}
		if !cfg.LogtoManagement.Enabled() || cfg.LogtoManagement.ClientID != "m2m-id" ||
			cfg.LogtoManagement.ClientSecret.Reveal() != "m2m-secret" ||
			cfg.LogtoManagement.Resource != "https://default.logto.app/api" {
			t.Fatalf("unexpected LogtoManagement: %+v", cfg.LogtoManagement)
		}
		if cfg.LogtoManagement.ClientSecret.String() != redacted {
			t.Fatalf("secret not redacted: %q", cfg.LogtoManagement.ClientSecret.String())
		}
	})

	t.Run("development-email keyless without management still starts", func(t *testing.T) {
		baseEnv(t)
		t.Setenv("ACCOUNT_TRIAL_IDENTITY_MODE", "development-email")
		t.Setenv("ENX_DEV_MODE", "true")
		t.Setenv("ACCOUNT_EMAIL_HMAC_KEY", "")
		if _, err := Load(""); err != nil {
			t.Fatalf("Load: %v", err)
		}
	})

	t.Run("development-email with management requires ACCOUNT_EMAIL_HMAC_KEY", func(t *testing.T) {
		baseEnv(t)
		t.Setenv("ACCOUNT_TRIAL_IDENTITY_MODE", "development-email")
		t.Setenv("ENX_DEV_MODE", "true")
		t.Setenv("ACCOUNT_EMAIL_HMAC_KEY", "")
		t.Setenv("LOGTO_MANAGEMENT_CLIENT_ID", "m2m-id")
		t.Setenv("LOGTO_MANAGEMENT_CLIENT_SECRET", "m2m-secret")
		t.Setenv("LOGTO_MANAGEMENT_RESOURCE", "https://default.logto.app/api")
		if _, err := Load(""); err == nil || !strings.Contains(err.Error(), "ACCOUNT_EMAIL_HMAC_KEY") {
			t.Fatalf("Load = %v, want error naming ACCOUNT_EMAIL_HMAC_KEY", err)
		}
		t.Setenv("ACCOUNT_EMAIL_HMAC_KEY", "test-hmac")
		if _, err := Load(""); err != nil {
			t.Fatalf("Load with key: %v", err)
		}
	})

	for _, tc := range []struct {
		name     string
		id       string
		secret   string
		resource string
		want     []string
	}{
		{"only client id", "m2m-id", "", "", []string{"LOGTO_MANAGEMENT_CLIENT_SECRET", "LOGTO_MANAGEMENT_RESOURCE"}},
		{"only client secret", "", "m2m-secret", "", []string{"LOGTO_MANAGEMENT_CLIENT_ID", "LOGTO_MANAGEMENT_RESOURCE"}},
		{"only resource", "", "", "https://default.logto.app/api", []string{"LOGTO_MANAGEMENT_CLIENT_ID", "LOGTO_MANAGEMENT_CLIENT_SECRET"}},
		{"missing resource", "m2m-id", "m2m-secret", "", []string{"LOGTO_MANAGEMENT_RESOURCE"}},
		{"missing secret", "m2m-id", "", "https://default.logto.app/api", []string{"LOGTO_MANAGEMENT_CLIENT_SECRET"}},
		{"missing client id", "", "m2m-secret", "https://default.logto.app/api", []string{"LOGTO_MANAGEMENT_CLIENT_ID"}},
		{"blank client id", "   ", "m2m-secret", "https://default.logto.app/api", []string{"LOGTO_MANAGEMENT_CLIENT_ID"}},
		{"padded client secret", "m2m-id", " m2m-secret ", "https://default.logto.app/api", []string{"LOGTO_MANAGEMENT_CLIENT_SECRET"}},
		{"invalid resource url", "m2m-id", "m2m-secret", "not-a-url", []string{"LOGTO_MANAGEMENT_RESOURCE"}},
		{"resource with query", "m2m-id", "m2m-secret", "https://default.logto.app/api?x=1", []string{"LOGTO_MANAGEMENT_RESOURCE"}},
	} {
		t.Run("incomplete_or_invalid/"+tc.name, func(t *testing.T) {
			baseEnv(t)
			t.Setenv("LOGTO_MANAGEMENT_CLIENT_ID", tc.id)
			t.Setenv("LOGTO_MANAGEMENT_CLIENT_SECRET", tc.secret)
			t.Setenv("LOGTO_MANAGEMENT_RESOURCE", tc.resource)
			_, err := Load("")
			if err == nil {
				t.Fatalf("accepted invalid Logto management config")
			}
			for _, w := range tc.want {
				if !strings.Contains(err.Error(), w) {
					t.Errorf("error %q does not name %s", err.Error(), w)
				}
			}
		})
	}

	t.Run("issuer validation enforces https, loopback-only dev http, and clean /oidc path", func(t *testing.T) {
		for _, tc := range []struct {
			name   string
			issuer string
			dev    bool
			wantOK bool
		}{
			{"non-/oidc path", "https://logto.example/custom", false, false},
			{"trailing empty query", "https://logto.example/oidc?", false, false},
			{"trailing empty fragment", "https://logto.example/oidc#", false, false},
			{"https trailing slash", "https://logto.example/oidc/", false, true},
			{"non-loopback http in prod", "http://logto.example/oidc", false, false},
			{"non-loopback http in dev", "http://logto.example/oidc", true, false},
			{"loopback ipv4 http in prod", "http://127.0.0.1:3001/oidc", false, false},
			{"loopback ipv4 http in dev", "http://127.0.0.1:3001/oidc", true, true},
			{"localhost http in dev", "http://localhost:3001/oidc", true, true},
			{"loopback ipv6 http in dev", "http://[::1]:3001/oidc", true, true},
		} {
			t.Run(tc.name, func(t *testing.T) {
				baseEnv(t)
				t.Setenv("OIDC_ISSUER", tc.issuer)
				t.Setenv("ENX_DEV_MODE", strconv.FormatBool(tc.dev))
				t.Setenv("LOGTO_MANAGEMENT_CLIENT_ID", "m2m-id")
				t.Setenv("LOGTO_MANAGEMENT_CLIENT_SECRET", "m2m-secret")
				t.Setenv("LOGTO_MANAGEMENT_RESOURCE", "https://default.logto.app/api")
				_, err := Load("")
				if (err == nil) != tc.wantOK {
					t.Fatalf("Load(%q, dev=%v) err = %v, wantOK = %v", tc.issuer, tc.dev, err, tc.wantOK)
				}
				if !tc.wantOK && !strings.Contains(err.Error(), "OIDC_ISSUER") {
					t.Errorf("error %q does not name OIDC_ISSUER", err.Error())
				}
			})
		}
	})

	t.Run("subject claim must be sub when management is set", func(t *testing.T) {
		baseEnv(t)
		t.Setenv("OIDC_SUBJECT_CLAIM", "custom_uid")
		if _, err := Load(""); err != nil {
			t.Fatalf("custom subject claim without management should load: %v", err)
		}
		t.Setenv("LOGTO_MANAGEMENT_CLIENT_ID", "m2m-id")
		t.Setenv("LOGTO_MANAGEMENT_CLIENT_SECRET", "m2m-secret")
		t.Setenv("LOGTO_MANAGEMENT_RESOURCE", "https://default.logto.app/api")
		if _, err := Load(""); err == nil || !strings.Contains(err.Error(), "OIDC_SUBJECT_CLAIM") {
			t.Fatalf("Load = %v, want error naming OIDC_SUBJECT_CLAIM", err)
		}
	})

	t.Run("ResolveLogtoManagementEndpoints builds URLs from parsed path", func(t *testing.T) {
		tok, api, err := ResolveLogtoManagementEndpoints("https://logto.example/tenant/oidc/", false)
		if err != nil {
			t.Fatalf("ResolveLogtoManagementEndpoints: %v", err)
		}
		if tok != "https://logto.example/tenant/oidc/token" || api != "https://logto.example/tenant/api" {
			t.Fatalf("got (%q, %q)", tok, api)
		}
	})

	t.Run("rejected in clerk mode", func(t *testing.T) {
		isolate(t)
		t.Setenv("AUTH_PROVIDER", "clerk")
		t.Setenv("LOGTO_MANAGEMENT_CLIENT_ID", "m2m-id")
		if _, err := Load(""); err == nil || !strings.Contains(err.Error(), "AUTH_PROVIDER") {
			t.Fatalf("Load = %v, want error naming AUTH_PROVIDER", err)
		}
	})
}
