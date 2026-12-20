//go:build integration

package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stripe/stripe-go/v86/webhook"

	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/utils/sqlitex"

	"github.com/gin-gonic/gin"
	stripeSDK "github.com/stripe/stripe-go/v86"
)

func billingStartupConfig(t *testing.T) *config.Config {
	t.Helper()
	gin.SetMode(gin.TestMode)
	cfg := config.Default()
	cfg.DB.Path = filepath.Join(t.TempDir(), "billing.db")
	cfg.Log.Level = "error"

	cfg.Stripe.SecretKey = "sk_test_startup"
	cfg.Stripe.WebhookSecret = "whsec_startup"
	cfg.App.FrontendBaseURL = "https://app.example.test"
	return cfg
}

func startupStripeClient(t *testing.T) *stripeSDK.Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	t.Cleanup(server.Close)
	backend := stripeSDK.GetBackendWithConfig(stripeSDK.APIBackend, &stripeSDK.BackendConfig{
		URL: stripeSDK.String(server.URL), HTTPClient: server.Client(), MaxNetworkRetries: stripeSDK.Int64(0),
	})
	return stripeSDK.NewClient("sk_test_startup", stripeSDK.WithBackends(&stripeSDK.Backends{API: backend}))
}

func TestApplicationCutoverStartsFreshAndMountsDurableBilling(t *testing.T) {
	restoreBillingDatabase(t)
	cfg := billingStartupConfig(t)
	previous := sqlitex.DB
	app, err := Initialize(context.Background(), cfg, metrics.New(), startupStripeClient(t))
	closeNewBillingDatabase(t, previous)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := app.billing.stop(ctx); err != nil {
			t.Error(err)
		}
	})
	assertBillingMigrationOrder(t)
	if db := app.DB(); db == nil || db != sqlitex.DB {
		t.Errorf("app.DB() = %p, want the handle opened at startup %p", db, sqlitex.DB)
	}
	routes := map[string]bool{}
	for _, route := range app.router.Routes() {
		routes[route.Method+" "+route.Path] = true
	}
	for _, route := range []string{
		"POST /billing/webhook", "POST /api/billing/checkout/subscription", "POST /api/billing/checkout/topup",
		"POST /api/billing/portal", "POST /api/billing/portal/plan-change",
		"POST /api/billing/support", "GET /api/admin/webhook-events", "GET /api/admin/subscription-conflicts",
	} {
		if !routes[route] {
			t.Errorf("missing route %s", route)
		}
	}
	w := httptest.NewRecorder()
	payload := []byte(`{"id":"evt_startup","object":"event","type":"invoice.paid","created":1700000000,"livemode":false,"data":{"object":{"id":"in_startup","object":"invoice"}}}`)
	signed := webhook.GenerateTestSignedPayload(&webhook.UnsignedPayload{Payload: payload, Secret: cfg.Stripe.WebhookSecret.Reveal()})
	req := httptest.NewRequest(http.MethodPost, "/billing/webhook", strings.NewReader(string(payload)))
	req.Header.Set("Stripe-Signature", signed.Header)
	app.router.ServeHTTP(w, req)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("undiscovered durable receiver = %d, want 503: %s", w.Code, w.Body.String())
	}
}

func TestApplicationRestartsOnItsOwnDatabase(t *testing.T) {
	restoreBillingDatabase(t)
	cfg := billingStartupConfig(t)
	client := startupStripeClient(t)
	first := startTestApplication(t, context.Background(), cfg, client)
	if err := first.stopBilling(context.Background()); err != nil {
		t.Fatal(err)
	}
	closeCurrentStartupDatabase(t)
	second := startTestApplication(t, context.Background(), cfg, client)
	assertBillingMigrationOrder(t)
	if err := second.stopBilling(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func startTestApplication(t *testing.T, ctx context.Context, cfg *config.Config, client *stripeSDK.Client) *Application {
	t.Helper()
	previous := sqlitex.DB
	a, err := Initialize(ctx, cfg, metrics.New(), client)
	closeNewBillingDatabase(t, previous)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		shutdown, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := a.stopBilling(shutdown); err != nil {
			t.Error(err)
		}
	})
	return a
}

func TestApplicationRefusesADatabaseItCannotOpen(t *testing.T) {
	restoreBillingDatabase(t)
	cfg := billingStartupConfig(t)
	file := filepath.Join(t.TempDir(), "regular-file")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg.DB.Path = filepath.Join(file, "enx.db")
	a, err := Initialize(context.Background(), cfg, metrics.New(), startupStripeClient(t))
	if err == nil || a != nil {
		t.Fatalf("Initialize = %v, %v; want no application and an error", a, err)
	}
}

func TestApplicationCountsBusyErrorsOnItsDatabase(t *testing.T) {
	restoreBillingDatabase(t)
	startTestApplication(t, context.Background(), billingStartupConfig(t), startupStripeClient(t))
	if sqlitex.DB.Callback().Query().Get("enx:sqlite_busy") == nil {
		t.Fatal("the opened database has no busy counter")
	}
}

func closeCurrentStartupDatabase(t *testing.T) {
	t.Helper()
	db, err := sqlitex.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestApplicationLogtoLifecycleUnavailable(t *testing.T) {
	restoreBillingDatabase(t)
	cfg := billingStartupConfig(t)
	issuer := clerktest.NewES384Issuer(t)
	logtoConfig(cfg, issuer)
	app := startTestApplication(t, context.Background(), cfg, startupStripeClient(t))
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()
	assertLogtoLifecycleUnavailable(t, ts.URL, issuer)
}

func TestApplicationLogtoStartsWithoutStripe(t *testing.T) {
	restoreBillingDatabase(t)
	cfg := billingStartupConfig(t)
	issuer := clerktest.NewES384Issuer(t)
	logtoConfig(cfg, issuer)
	cfg.Stripe.SecretKey = ""
	cfg.Stripe.WebhookSecret = ""
	app := startTestApplication(t, context.Background(), cfg, nil)

	ping := httptest.NewRecorder()
	app.Handler().ServeHTTP(ping, httptest.NewRequest(http.MethodGet, "/ping", nil))
	if ping.Code != http.StatusOK {
		t.Fatalf("GET /ping = %d, want 200", ping.Code)
	}
	for _, path := range []string{"/billing/webhook", "/api/billing/checkout/subscription", "/api/billing/checkout/topup"} {
		response := httptest.NewRecorder()
		app.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodPost, path, nil))
		if response.Code != http.StatusNotFound {
			t.Errorf("POST %s = %d, want 404", path, response.Code)
		}
	}
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()
	assertLogtoLifecycleUnavailable(t, ts.URL, issuer)
}

func TestApplicationRejectsMissingStripeClientWhenRequired(t *testing.T) {
	for _, tc := range []struct {
		name, provider           string
		secretKey, webhookSecret bool
	}{
		{name: "clerk", provider: "clerk"},
		{name: "logto-webhook-only", provider: "logto", webhookSecret: true},
		{name: "logto-key-only", provider: "logto", secretKey: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			restoreBillingDatabase(t)
			cfg := billingStartupConfig(t)
			cfg.AuthProvider = tc.provider
			if !tc.secretKey {
				cfg.Stripe.SecretKey = ""
			}
			if !tc.webhookSecret {
				cfg.Stripe.WebhookSecret = ""
			}
			previous := sqlitex.DB
			application, err := Initialize(context.Background(), cfg, metrics.New(), nil)
			closeNewBillingDatabase(t, previous)
			if err == nil || !strings.Contains(err.Error(), "no Stripe client") || application != nil {
				t.Fatalf("Initialize = %v, %v; want a missing Stripe client error", application, err)
			}
		})
	}
}
