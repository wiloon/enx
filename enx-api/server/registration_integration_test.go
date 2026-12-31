//go:build integration

package server

import (
	"bytes"
	"context"
	"enx-api/account"
	accountadapters "enx-api/account/adapters"
	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/schema"
	"enx-api/utils/sqlitex/sqlitextest"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
	gormlog "gorm.io/gorm/logger"
)

const registrationPath = "/api/account/registrations/"

func registrationTestConfig() *config.Config {
	cfg := config.Default()
	cfg.Account.RegistrationApps = []config.RegistrationApp{
		{Provider: "logto", App: "web", Issuer: "https://registration.example.test", Deployment: "test"},
	}
	return cfg
}

func TestRegistrationStartWithoutAdapter(t *testing.T) {
	db := sqlitextest.Open(t)
	server := httptest.NewServer(setupRouterWithClients(db, registrationTestConfig(), metrics.New(), nil, nil))
	t.Cleanup(server.Close)
	status, body := doJSONBody(t, http.MethodPost, server.URL+registrationPath+"start", "", map[string]string{"provider": "logto", "app": "web"})
	assertRegistrationFailure(t, status, body, 403, "registration_provider_unavailable")
	deletionCount(t, db, "SELECT count(*) FROM registration_attempts", 0)
}

type registrationFixture struct {
	t       *testing.T
	db      *gorm.DB
	service *account.Registrations
	url     string
	started chan account.RegistrationStart
	now     atomic.Int64
	logs    bytes.Buffer
	token   string
}

func newRegistrationFixture(t *testing.T) *registrationFixture {
	jwks := clerktest.NewEnv(t)
	cfg := registrationTestConfig()
	cfg.Clerk = jwks.Config()
	f := &registrationFixture{t: t, db: sqlitextest.Open(t), started: make(chan account.RegistrationStart, 1)}
	f.now.Store(time.Now().Unix())
	f.db.Logger = gormlog.New(log.New(&f.logs, "", 0), gormlog.Config{LogLevel: gormlog.Info})
	f.service = newRegistrations(f.db, cfg, map[string]account.RegistrationHandoff{
		"logto": func(_ context.Context, s account.RegistrationStart) (string, error) {
			f.started <- s
			return "https://handoff.example.test", nil
		},
	}, func() time.Time { return time.Unix(f.now.Load(), 0) })
	ts := httptest.NewServer(setupRouterWithRecordingIndex(f.db, cfg, metrics.New(), nil, nil, nil, nil, nil, f.service))
	t.Cleanup(ts.Close)
	f.url = ts.URL
	f.token = jwks.SignSessionToken(t, jwt.MapClaims{"sub": "registration-subject", "email": "session@example.test"})
	return f
}

func (f *registrationFixture) start() account.RegistrationBinding {
	f.t.Helper()
	status, body := doJSONBody(f.t, http.MethodPost, f.url+registrationPath+"start", f.token, map[string]string{"provider": "logto", "app": "web"})
	if status != 200 || body["handoff"] != "https://handoff.example.test" || len(body) != 3 {
		f.t.Fatalf("start = %d %v", status, body)
	}
	start := <-f.started
	if start.Attempt == "" || start.Correlation == "" || start.Attempt == start.Correlation ||
		body["attempt"] != start.Attempt || body["expires_at"] != float64(start.ExpiresAt) ||
		start.Scope.Issuer != "https://registration.example.test" || start.Scope.Deployment != "test" {
		f.t.Fatalf("start handoff scope or credentials invalid")
	}
	return account.RegistrationBinding{Attempt: start.Attempt, Correlation: start.Correlation, Scope: start.Scope, Transaction: "provider-transaction"}
}

func TestRegistrationVerifiedCompletionBindsOneTransaction(t *testing.T) {
	f := newRegistrationFixture(t)
	ctx := context.Background()
	status, body := doJSONBody(t, http.MethodPost, f.url+registrationPath+"start", "", map[string]string{"provider": "logto", "app": "unlisted"})
	assertRegistrationFailure(t, status, body, 403, "registration_provider_unavailable")
	deletionCount(t, f.db, "SELECT count(*) FROM registration_attempts", 0)
	binding := f.start()
	identity := account.VerifiedRegistrationIdentity{Subject: "registration-subject", Email: "verified@example.test", WeChatUnionID: "verified-unionid", Name: "verified-name", AvatarURL: "https://verified.example.test", Method: "wechat"}
	reject := func(b account.RegistrationBinding, id account.VerifiedRegistrationIdentity) {
		t.Helper()
		if result, err := f.service.Complete(ctx, b, id); !errors.Is(err, account.ErrRegistrationInvalid) || result.Value != "" {
			t.Fatalf("expected completion to reject invalid binding or identity, got %v", err)
		}
	}
	reject(binding, identity)
	for range 2 {
		if err := f.service.Bind(ctx, binding); err != nil {
			t.Fatalf("bind transaction: %v", err)
		}
	}
	other := binding
	other.Transaction += "-other"
	if err := f.service.Bind(ctx, other); !errors.Is(err, account.ErrRegistrationInvalid) {
		t.Fatalf("rebind = %v", err)
	}
	mismatches := map[string]func(*account.RegistrationBinding){
		"attempt":     func(b *account.RegistrationBinding) { b.Attempt += "-other" },
		"transaction": func(b *account.RegistrationBinding) { b.Transaction += "-other" },
		"correlation": func(b *account.RegistrationBinding) { b.Correlation += "-other" },
		"provider":    func(b *account.RegistrationBinding) { b.Scope.Provider = "clerk" },
		"issuer":      func(b *account.RegistrationBinding) { b.Scope.Issuer += "-other" },
		"app":         func(b *account.RegistrationBinding) { b.Scope.App += "-other" },
		"deployment":  func(b *account.RegistrationBinding) { b.Scope.Deployment += "-other" },
	}
	for name, mismatch := range mismatches {
		bad := binding
		mismatch(&bad)
		if _, err := f.service.Complete(ctx, bad, identity); !errors.Is(err, account.ErrRegistrationInvalid) {
			t.Errorf("%s mismatch = %v, want invalid registration", name, err)
		}
	}
	reject(binding, account.VerifiedRegistrationIdentity{})
	f.logs.Reset()
	first, err := f.service.Complete(ctx, binding, identity)
	if err != nil || first.Value == "" {
		t.Fatalf("verified completion: %v", err)
	}
	traces := f.logs.String()
	if !strings.Contains(traces, "UPDATE `registration_attempts` SET") || !strings.Contains(traces, "?") {
		t.Fatal("verified completion SQL was not traced with placeholders")
	}
	for _, value := range []string{binding.Attempt, binding.Correlation, binding.Transaction, identity.Subject, identity.Email, identity.WeChatUnionID, identity.Name, identity.AvatarURL, identity.Method, first.Value} {
		if strings.Contains(traces, value) {
			t.Fatal("verified completion SQL trace contains a bound registration value")
		}
	}
	f.now.Add(1)
	retry, err := f.service.Complete(ctx, binding, identity)
	if err != nil || retry != first {
		t.Fatalf("repeat verified completion changed its credential or expiry: %v", err)
	}
	otherIdentity := identity
	otherIdentity.Subject += "-other"
	reject(binding, otherIdentity)
	var row schema.RegistrationAttempt
	if err := f.db.Take(&row).Error; err != nil || row.Identity != identity {
		t.Fatalf("verified identity was not preserved: %v", err)
	}
}

func assertRegistrationFailure(t *testing.T, status int, body map[string]any, wantStatus int, code string) {
	t.Helper()
	message, _ := body["message"].(string)
	if status != wantStatus || body["code"] != code || body["success"] != false || message == "" {
		t.Fatalf("response = %d %v, want %d %s", status, body, wantStatus, code)
	}
}

func TestRegistrationConfirmationRecoversAfterLostResponse(t *testing.T) {
	f := newRegistrationFixture(t)
	binding := f.start()
	credential := f.verify(binding)
	payload := map[string]any{"attempt": binding.Attempt, "confirmation": credential.Value, "confirm": false}
	confirm := f.url + registrationPath + "confirm"
	status, body := doJSONBody(t, http.MethodPost, confirm, f.token, payload)
	assertRegistrationFailure(t, status, body, 400, "invalid_request")
	payload["confirm"] = true
	payload["confirmation"] = "ordinary-session"
	status, body = doJSONBody(t, http.MethodPost, confirm, f.token, payload)
	assertRegistrationFailure(t, status, body, 403, "registration_confirmation_invalid")
	payload["confirmation"] = credential.Value
	second := f.start()
	payload["attempt"] = second.Attempt
	status, body = doJSONBody(t, http.MethodPost, confirm, "", payload)
	assertRegistrationFailure(t, status, body, 403, "registration_confirmation_invalid")
	payload["attempt"] = binding.Attempt

	// RAISE(FAIL) leaves the write in place until the enclosing transaction rolls it back.
	deletionSQL(t, f.db, "CREATE TRIGGER fail_confirmation AFTER UPDATE OF evidence ON registration_attempts WHEN NEW.evidence != '' BEGIN SELECT RAISE(FAIL, 'confirmation write failed'); END")
	f.logs.Reset()
	status, body = doJSONBody(t, http.MethodPost, confirm, "", payload)
	assertRegistrationFailure(t, status, body, 500, "internal_error")
	if traces := f.logs.String(); !strings.Contains(traces, "confirmation write failed") || !strings.Contains(traces, "`evidence`=?") ||
		strings.Contains(traces, credential.Value) || strings.Contains(traces, "registration-subject") {
		t.Fatal("failed confirmation trace missing or contains bound credentials")
	}
	deletionCount(t, f.db, "SELECT count(*) FROM registration_attempts WHERE evidence != ''", 0)
	deletionSQL(t, f.db, "DROP TRIGGER fail_confirmation")
	f.logs.Reset()

	type response struct {
		status int
		body   map[string]any
		err    error
	}
	responses := make(chan response, 4)
	// The first successful response is discarded by the caller.
	for range cap(responses) {
		go func() {
			status, body, err := requestJSONBody(http.MethodPost, confirm, "", payload)
			responses <- response{status, body, err}
		}()
	}
	first := <-responses
	assertSuccess := func(r response, evidence any) {
		t.Helper()
		if r.err != nil || r.status != 200 || r.body["evidence"] != evidence || evidence == "" ||
			r.body["expires_at"] != float64(credential.ExpiresAt) {
			t.Fatalf("confirmation lost its original evidence or expiry: status=%d err=%v", r.status, r.err)
		}
	}
	evidence, _ := first.body["evidence"].(string)
	assertSuccess(first, evidence)
	for range cap(responses) - 1 {
		assertSuccess(<-responses, evidence)
	}
	if traces := f.logs.String(); !strings.Contains(traces, "`evidence`=?") || strings.Contains(traces, evidence) || strings.Contains(traces, credential.Value) {
		t.Fatal("successful confirmation trace missing or contains registration credentials")
	}
	f.now.Add(1)
	status, body = doJSONBody(t, http.MethodPost, confirm, "", payload)
	assertSuccess(response{status: status, body: body}, evidence)
	deletionCount(t, f.db, "SELECT count(*) FROM users", 0)
	deletionCount(t, f.db, "SELECT count(*) FROM credit_accounts", 0)

	f.now.Store(credential.ExpiresAt)
	status, body = doJSONBody(t, http.MethodPost, confirm, "", payload)
	assertRegistrationFailure(t, status, body, 403, "registration_confirmation_invalid")
}

func (f *registrationFixture) verify(binding account.RegistrationBinding) account.RegistrationCredential {
	f.t.Helper()
	ctx := context.Background()
	if err := f.service.Bind(ctx, binding); err != nil {
		f.t.Fatal(err)
	}
	credential, err := f.service.Complete(ctx, binding, account.VerifiedRegistrationIdentity{Subject: "registration-subject"})
	if err != nil {
		f.t.Fatal(err)
	}
	return credential
}

func TestRegistrationCleanupRemovesOnlyExpiredAttempts(t *testing.T) {
	f := newRegistrationFixture(t)
	expired := f.verify(f.start())
	f.now.Add(1)
	live := f.start()
	live.Transaction += "-fresh"
	f.verify(live)
	f.now.Store(expired.ExpiresAt)
	deletionSQL(t, f.db, "CREATE TABLE registration_consumptions (evidence TEXT)")
	deletionSQL(t, f.db, "INSERT INTO registration_consumptions VALUES ('consumed')")
	if err := accountadapters.NewRegistrationStore(f.db).PurgeExpired(context.Background(), time.Unix(f.now.Load(), 0)); err != nil {
		t.Fatal(err)
	}
	deletionCount(t, f.db, "SELECT count(*) FROM registration_attempts", 1)
	deletionCount(t, f.db, "SELECT count(*) FROM registration_attempts WHERE expires_at > "+strconv.FormatInt(expired.ExpiresAt, 10), 1)
	deletionCount(t, f.db, "SELECT count(*) FROM registration_consumptions", 1)
}
