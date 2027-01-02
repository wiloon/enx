//go:build integration

package server

import (
	"bytes"
	"context"
	"database/sql"
	"enx-api/account"
	accountadapters "enx-api/account/adapters"
	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
	gormlog "gorm.io/gorm/logger"
)

const registrationPath = "/api/account/registrations"
const registrationSubject = "registration-subject"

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
	status, body := doJSONBody(t, http.MethodPost, server.URL+registrationPath+"/start", "", map[string]string{"provider": "logto", "app": "web"})
	assertRegistrationFailure(t, status, body, 403, "registration_provider_unavailable")
	deletionCount(t, db, "SELECT count(*) FROM registration_attempts", 0)
}

type registrationFixture struct {
	t          *testing.T
	db         *gorm.DB
	service    *account.Registrations
	url        string
	started    chan account.RegistrationStart
	now        atomic.Int64
	logs       bytes.Buffer
	token      string
	adminToken string
	issuer     *clerktest.ES384Issuer
	cfg        *config.Config
	metrics    *metrics.Metrics
}

func newRegistrationFixture(t *testing.T) *registrationFixture {
	return newRegistrationFixtureFor(t, "clerk", config.ProvisioningLegacy)
}

func newRegistrationFixtureFor(t *testing.T, provider, mode string) *registrationFixture {
	return newRegistrationFixtureIssuer(t, provider, mode, "")
}

func newRegistrationFixtureIssuer(t *testing.T, provider, mode, registrationIssuer string) *registrationFixture {
	jwks := clerktest.NewEnv(t)
	cfg := registrationTestConfig()
	cfg.Clerk = jwks.Config()
	cfg.AuthProvider = provider
	cfg.Account.ProvisioningMode = mode
	cfg.Account.RegistrationApps[0].Provider = provider
	cfg.Account.EmailHMACKey = "test-hmac"
	cfg.Admin.AuthSubjects = []string{adminSub}
	f := &registrationFixture{t: t, db: sqlitextest.Open(t), started: make(chan account.RegistrationStart, 1), cfg: cfg, metrics: metrics.New()}
	f.token = jwks.SignSessionToken(t, jwt.MapClaims{"sub": registrationSubject, "email": "alice@example.test"})
	f.adminToken = jwks.SignSessionToken(t, jwt.MapClaims{"sub": adminSub, "email": "admin@example.test"})
	if provider == "logto" {
		issuer := clerktest.NewES384Issuer(t)
		logtoConfig(cfg, issuer)
		f.issuer = issuer
		if registrationIssuer != "" {
			cfg.Account.RegistrationApps[0].Issuer = registrationIssuer
		}
		f.token = signLogtoToken(t, issuer, registrationSubject, jwt.MapClaims{"email": "", "wechat_unionid": "test-union"})
		f.adminToken = signLogtoTrialToken(t, issuer, adminSub, "admin-union")
	}
	f.now.Store(time.Now().Unix())
	f.db.Logger = gormlog.New(log.New(&f.logs, "", 0), gormlog.Config{LogLevel: gormlog.Info})
	f.service = newRegistrations(f.db, cfg, map[string]account.RegistrationHandoff{
		provider: func(_ context.Context, s account.RegistrationStart) (string, error) {
			f.started <- s
			return "https://handoff.example.test", nil
		},
	}, func() time.Time { return time.Unix(f.now.Load(), 0) })
	ts := httptest.NewServer(setupRouterWithRecordingIndex(f.db, cfg, f.metrics, nil, deletionClerk{remove: func() error { return nil }}, nil, nil, nil, f.service, nil))
	t.Cleanup(ts.Close)
	f.url = ts.URL
	return f
}

func (f *registrationFixture) start() account.RegistrationBinding {
	f.t.Helper()
	status, body := doJSONBody(f.t, http.MethodPost, f.url+registrationPath+"/start", f.token, map[string]string{"provider": f.cfg.AuthProvider, "app": "web"})
	if status != 200 || body["handoff"] != "https://handoff.example.test" || len(body) != 3 {
		f.t.Fatalf("start = %d %v", status, body)
	}
	start := <-f.started
	if start.Attempt == "" || start.Correlation == "" || start.Attempt == start.Correlation ||
		body["attempt"] != start.Attempt || body["expires_at"] != float64(start.ExpiresAt) ||
		start.Scope.Issuer != f.cfg.Account.RegistrationApps[0].Issuer || start.Scope.Deployment != "test" {
		f.t.Fatalf("start handoff scope or credentials invalid")
	}
	return account.RegistrationBinding{Attempt: start.Attempt, Correlation: start.Correlation, Scope: start.Scope, Transaction: "provider-transaction"}
}

func TestRegistrationVerifiedCompletionBindsOneTransaction(t *testing.T) {
	f := newRegistrationFixture(t)
	ctx := context.Background()
	status, body := doJSONBody(t, http.MethodPost, f.url+registrationPath+"/start", "", map[string]string{"provider": f.cfg.AuthProvider, "app": "unlisted"})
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
		"provider":    func(b *account.RegistrationBinding) { b.Scope.Provider += "-other" },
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
	confirm := f.url + registrationPath + "/confirm"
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
	return f.complete(binding, account.VerifiedRegistrationIdentity{Subject: registrationSubject})
}

func (f *registrationFixture) complete(binding account.RegistrationBinding, identity account.VerifiedRegistrationIdentity) account.RegistrationCredential {
	f.t.Helper()
	ctx := context.Background()
	if err := f.service.Bind(ctx, binding); err != nil {
		f.t.Fatal(err)
	}
	credential, err := f.service.Complete(ctx, binding, identity)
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
	if err := accountadapters.NewRegistrationStore(f.db).PurgeExpired(context.Background(), time.Unix(f.now.Load(), 0)); err != nil {
		t.Fatal(err)
	}
	deletionCount(t, f.db, "SELECT count(*) FROM registration_attempts", 1)
	deletionCount(t, f.db, "SELECT count(*) FROM registration_attempts WHERE expires_at > "+strconv.FormatInt(expired.ExpiresAt, 10), 1)
}

func (f *registrationFixture) confirm(binding account.RegistrationBinding, credential account.RegistrationCredential) (int, map[string]any) {
	f.t.Helper()
	return doJSONBody(f.t, http.MethodPost, f.url+registrationPath+"/confirm", "", map[string]any{
		"attempt": binding.Attempt, "confirmation": credential.Value, "confirm": true,
	})
}

func (f *registrationFixture) evidence(binding account.RegistrationBinding, credential account.RegistrationCredential) string {
	f.t.Helper()
	status, body := f.confirm(binding, credential)
	value, _ := body["evidence"].(string)
	if status != 200 || value == "" {
		f.t.Fatalf("confirm = %d %v", status, body)
	}
	return value
}

func TestRegistrationRedemptionPersistsProfileAndTrialBeforeSignIn(t *testing.T) {
	for _, tc := range []struct {
		scenario, provider, mode, email, verifiedName, wantName, grantTable string
	}{
		{"clerk fallback", "clerk", config.ProvisioningLegacy, "alice@example.test", "", "alice", "trial_grants"},
		{"clerk verified name", "clerk", config.ProvisioningLegacy, "alice@example.test", " \tAlice Nguyen \n", "Alice Nguyen", "trial_grants"},
		{"logto fallback", "logto", config.ProvisioningLegacy, "", "", "user-registra", "wechat_trial_grants"},
		{"clerk explicit-only", "clerk", config.ProvisioningExplicitOnly, "alice@example.test", "", "alice", "trial_grants"},
		{"logto explicit-only", "logto", config.ProvisioningExplicitOnly, "", "", "user-registra", "wechat_trial_grants"},
	} {
		t.Run(tc.scenario, func(t *testing.T) {
			f := newRegistrationFixtureFor(t, tc.provider, tc.mode)
			binding := f.start()
			credential := f.complete(binding, account.VerifiedRegistrationIdentity{
				Subject: registrationSubject, Email: " " + tc.email + " ", WeChatUnionID: "test-union",
				Name: tc.verifiedName, AvatarURL: " https://avatar.example.test ",
			})
			f.evidence(binding, credential) // The first confirmation response was lost.
			evidence := f.evidence(binding, credential)
			payload := map[string]string{"provider": tc.provider, "evidence": evidence}
			id := f.redeem(evidence)
			users := accountadapters.NewUsers(f.db)
			user, ok, err := users.Get(context.Background(), id)
			if err != nil || !ok || user.AuthSubject != registrationSubject || user.Email != tc.email ||
				user.Name != tc.wantName || user.AvatarURL != "https://avatar.example.test" {
				t.Fatalf("persisted registration profile = %+v, found=%v, err=%v", user, ok, err)
			}
			deletionCount(t, f.db, "SELECT count(*) FROM "+tc.grantTable, 1)
			deletionCount(t, f.db, "SELECT trial_balance FROM credit_accounts", int(f.cfg.Credits.Trial.Amount))
			assertStoredRegistrationMethod(t, f.db, id, "")
			if retry := f.redeem(evidence); retry != id {
				t.Fatalf("retry returned %q, want %q", retry, id)
			}
			f.now.Store(credential.ExpiresAt)
			status, body := doJSONBody(t, http.MethodPost, f.url+registrationPath, "", payload)
			assertRegistrationFailure(t, status, body, 403, "registration_evidence_invalid")
		})
	}
}

func (f *registrationFixture) redeem(evidence string) string {
	f.t.Helper()
	status, body := f.requestRedemption(f.url, f.cfg.AuthProvider, evidence)
	id, _ := body["id"].(string)
	if status != 200 || id == "" || len(body) != 1 {
		f.t.Fatalf("redeem = %d %v", status, body)
	}
	return id
}

func TestRegistrationDeletionRequiresFreshAuthorization(t *testing.T) {
	for _, provider := range []string{"clerk", "logto"} {
		for _, reset := range []bool{false, true} {
			t.Run(provider+"/reset="+strconv.FormatBool(reset), func(t *testing.T) {
				f := newRegistrationFixtureFor(t, provider, config.ProvisioningLegacy)
				identity := account.VerifiedRegistrationIdentity{Subject: registrationSubject, WeChatUnionID: "test-union", Name: "Alice"}
				if provider == "clerk" {
					identity.Email = "alice@example.test"
				}
				bindings := []account.RegistrationBinding{f.start(), f.start(), f.start()}
				credentials := []account.RegistrationCredential{
					f.complete(bindings[0], identity), f.complete(bindings[1], identity), f.complete(bindings[2], identity),
				}
				used, unused := f.evidence(bindings[0], credentials[0]), f.evidence(bindings[1], credentials[1])
				id := f.redeem(used)
				var status int
				var body map[string]any
				if reset {
					status, body = doJSON(t, http.MethodDelete, f.url+"/api/admin/users/"+id+"?resetTrial=true", f.adminToken)
				} else {
					status, body = doJSONBody(t, http.MethodDelete, f.url+"/api/me", f.token, map[string]string{"confirmation": "DELETE"})
				}
				if status != 200 {
					t.Fatalf("delete = %d %v", status, body)
				}
				for i, binding := range bindings {
					if result, err := f.service.Complete(context.Background(), binding, identity); !errors.Is(err, account.ErrRegistrationInvalid) || result.Value != "" {
						t.Fatalf("completion replay %d = %v", i, err)
					}
					status, body := f.confirm(binding, credentials[i])
					assertRegistrationFailure(t, status, body, 403, "registration_confirmation_invalid")
				}
				f.assertRedemptionReplayRejected(used, unused)
				deletionCount(t, f.db, "SELECT count(*) FROM registration_attempts", 0)
				deletionCount(t, f.db, "SELECT count(*) FROM registration_consumptions WHERE user_id = ''", 1)
				deletionCount(t, f.db, "SELECT count(*) FROM users WHERE auth_subject = 'registration-subject'", 0)

				f.now.Add(1)
				fresh := f.start()
				if replacement := f.redeem(f.evidence(fresh, f.complete(fresh, identity))); replacement == id {
					t.Fatal("fresh registration returned the deleted account")
				}
				wantTrial := 0
				if reset {
					wantTrial = int(f.cfg.Credits.Trial.Amount)
				}
				deletionCount(t, f.db, "SELECT coalesce(sum(trial_balance), 0) FROM credit_accounts JOIN users ON users.id = credit_accounts.user_id WHERE auth_subject = 'registration-subject'", wantTrial)
				f.assertRedemptionReplayRejected(used)
				f.now.Store(credentials[0].ExpiresAt)
				if err := accountadapters.NewRegistrationStore(f.db).PurgeExpired(context.Background(), time.Unix(f.now.Load(), 0)); err != nil {
					t.Fatal(err)
				}
				deletionCount(t, f.db, "SELECT count(*) FROM registration_consumptions WHERE user_id = ''", 0)
			})
		}
	}
}

func TestRegistrationRedemptionSerializesWithDeletion(t *testing.T) {
	f := newRegistrationFixture(t)
	used, unused := f.approveEmail(), f.approveEmail()
	f.redeem(used)

	// Pause deletion after it removes the registration attempts but before it commits.
	deletionPaused, releaseDeletion := make(chan struct{}), make(chan struct{})
	release := sync.OnceFunc(func() { close(releaseDeletion) })
	defer release()
	if err := f.db.Callback().Delete().After("gorm:delete").Register("pause_registration_invalidation", func(tx *gorm.DB) {
		if _, ok := tx.Statement.Dest.(*schema.RegistrationAttempt); ok && tx.Error == nil {
			close(deletionPaused)
			<-releaseDeletion
		}
	}); err != nil {
		t.Fatal(err)
	}

	// Observe redemption reaching the writer boundary while deletion is still open.
	sqlDB, err := f.db.DB()
	if err != nil {
		t.Fatal(err)
	}
	redeemBegan := make(chan struct{})
	signal := sync.OnceFunc(func() { close(redeemBegan) })
	pool := &registrationBeginObserver{DB: sqlDB, beforeBegin: func() {
		select {
		case <-deletionPaused:
			signal()
		default:
		}
	}}
	f.db.ConnPool, f.db.Statement.ConnPool = pool, pool

	type result struct {
		status int
		body   map[string]any
		err    error
	}
	request := func(method, path, token string, payload map[string]string) <-chan result {
		response := make(chan result, 1)
		go func() {
			status, body, err := requestJSONBody(method, f.url+path, token, payload)
			response <- result{status, body, err}
		}()
		return response
	}
	deleted := request(http.MethodDelete, "/api/me", f.token, map[string]string{"confirmation": "DELETE"})
	select {
	case <-deletionPaused:
	case reply := <-deleted:
		t.Fatalf("deletion finished before invalidation paused: %+v", reply)
	case <-time.After(5 * time.Second):
		t.Fatal("deletion did not reach registration invalidation")
	}

	redeemed := request(http.MethodPost, registrationPath, "", map[string]string{"provider": f.cfg.AuthProvider, "evidence": unused})
	select {
	case <-redeemBegan:
		release()
	case reply := <-redeemed:
		t.Fatalf("redemption finished before deletion committed: %+v", reply)
	case <-time.After(5 * time.Second):
		t.Fatal("redemption did not attempt to start a writer transaction")
	}

	if reply := <-deleted; reply.err != nil || reply.status != http.StatusOK {
		t.Fatalf("delete = %+v", reply)
	}
	reply := <-redeemed
	if reply.err != nil {
		t.Fatal(reply.err)
	}
	assertRegistrationFailure(t, reply.status, reply.body, 403, "registration_evidence_invalid")
	f.assertRedemptionReplayRejected(used, unused)
	deletionCount(t, f.db, "SELECT count(*) FROM users", 0)
	deletionCount(t, f.db, "SELECT count(*) FROM credit_accounts", 0)
	deletionCount(t, f.db, "SELECT count(*) FROM registration_attempts", 0)
	deletionCount(t, f.db, "SELECT count(*) FROM registration_consumptions", 1)
	deletionCount(t, f.db, "SELECT count(*) FROM registration_consumptions WHERE user_id = ''", 1)
}

type registrationBeginObserver struct {
	*sql.DB
	beforeBegin func()
}

func (o *registrationBeginObserver) BeginTx(ctx context.Context, opts *sql.TxOptions) (*sql.Tx, error) {
	o.beforeBegin()
	return o.DB.BeginTx(ctx, opts)
}

func (o *registrationBeginObserver) GetDBConn() (*sql.DB, error) { return o.DB, nil }

func (f *registrationFixture) assertRedemptionReplayRejected(evidence ...string) {
	f.t.Helper()
	for _, value := range evidence {
		status, body := f.requestRedemption(f.url, f.cfg.AuthProvider, value)
		assertRegistrationFailure(f.t, status, body, 403, "registration_evidence_invalid")
	}
}

func (f *registrationFixture) requestRedemption(base, provider, evidence string) (int, map[string]any) {
	f.t.Helper()
	return doJSONBody(f.t, http.MethodPost, base+registrationPath, "", map[string]string{"provider": provider, "evidence": evidence})
}

func TestRegistrationRedemptionRequiresCurrentScope(t *testing.T) {
	f := newRegistrationFixture(t)
	start := f.start()
	value := f.evidence(start, f.complete(start, account.VerifiedRegistrationIdentity{Subject: registrationSubject, Email: "alice@example.test"}))
	app := f.cfg.Account.RegistrationApps[0]
	for _, redeemed := range []bool{false, true} {
		if redeemed {
			f.redeem(value)
		}
		for name, change := range map[string]func(*config.Config, *config.RegistrationApp){
			"provider":   func(c *config.Config, _ *config.RegistrationApp) { c.AuthProvider = "logto" },
			"app":        func(_ *config.Config, a *config.RegistrationApp) { a.App += "-other" },
			"issuer":     func(_ *config.Config, a *config.RegistrationApp) { a.Issuer += "-other" },
			"deployment": func(_ *config.Config, a *config.RegistrationApp) { a.Deployment += "-other" },
		} {
			t.Run(name+"/redeemed="+strconv.FormatBool(redeemed), func(t *testing.T) {
				cfg, scope := *f.cfg, app
				change(&cfg, &scope)
				cfg.Account.RegistrationApps = []config.RegistrationApp{scope}
				ts := httptest.NewServer(setupRouterWithClients(f.db, &cfg, metrics.New(), nil, nil))
				defer ts.Close()
				f.logs.Reset()
				status, body := f.requestRedemption(ts.URL, cfg.AuthProvider, value)
				assertRegistrationFailure(t, status, body, 403, "registration_evidence_invalid")
				if strings.Contains(f.logs.String(), "FROM `users`") {
					t.Fatal("redemption looked up an account before checking scope")
				}
				want := 0
				if redeemed {
					want = 1
				}
				f.assertRedemptionCounts(want, want, want)
			})
		}
	}
}

func TestRegistrationRedemptionRefusesInvalidEvidenceAndIneligibleWinners(t *testing.T) {
	f := newRegistrationFixture(t)
	binding := f.start()
	credential := f.verify(binding)
	for _, tc := range []struct {
		provider, value, code string
		status                int
	}{
		{"clerk", "", "invalid_request", 400},
		{"clerk", credential.Value, "registration_evidence_invalid", 403},
		{"clerk", f.token, "registration_evidence_invalid", 403},
		{"logto", f.evidence(binding, credential), "registration_evidence_invalid", 403},
		{"clerk", f.evidence(binding, credential), "email_required", 403},
	} {
		status, body := f.requestRedemption(f.url, tc.provider, tc.value)
		assertRegistrationFailure(t, status, body, tc.status, tc.code)
		f.assertRedemptionCounts(0, 0, 0)
	}
	deletionSQL(t, f.db, "INSERT INTO users (id, auth_subject, status) VALUES ('blocked', ?, 'disabled')", registrationSubject)
	valid := f.approveEmail()
	status, body := f.requestRedemption(f.url, "clerk", valid)
	assertRegistrationFailure(t, status, body, 403, "account_disabled")
	f.assertRedemptionCounts(1, 0, 0)
}

func TestRegistrationRedemptionConvergesOnLegacyAndConcurrentWinners(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		t.Run("legacy="+strconv.FormatBool(legacy), func(t *testing.T) {
			f := newRegistrationFixture(t)
			first, second := f.approveEmail(), f.approveEmail()
			var want any
			if legacy {
				status, body := doJSON(t, http.MethodGet, f.url+"/api/me", f.token)
				if status != 200 || body["id"] == nil {
					t.Fatalf("legacy sign-in = %d %v", status, body)
				}
				want = body["id"]
			}
			type reply struct {
				status int
				body   map[string]any
				err    error
			}
			results := make(chan reply, 3)
			for _, evidence := range []string{first, second, first} {
				go func() {
					status, body, err := requestJSONBody(http.MethodPost, f.url+registrationPath, "", map[string]string{"provider": "clerk", "evidence": evidence})
					results <- reply{status, body, err}
				}()
			}
			for range cap(results) {
				redeemed := <-results
				if want == nil {
					want = redeemed.body["id"]
				}
				if redeemed.err != nil || redeemed.status != 200 || want == nil || redeemed.body["id"] != want {
					t.Fatalf("redemption = %+v, want winner %v", redeemed, want)
				}
			}
			f.assertRedemptionCounts(1, 1, 2)
			id, _ := want.(string)
			assertStoredRegistrationMethod(t, f.db, id, "")
		})
	}
}

func TestRegistrationMethodStaysWithTheWinningAccount(t *testing.T) {
	t.Run("only wechat is stored", func(t *testing.T) {
		f := newRegistrationFixtureFor(t, "logto", config.ProvisioningExplicitOnly)
		for _, method := range []string{"", "google", "github", "email", "wechat"} {
			t.Run(method, func(t *testing.T) {
				subject := "subject-" + method
				if method == "" {
					subject = "subject-absent"
				}
				binding := f.start()
				id := f.redeem(f.evidence(binding, f.complete(binding, account.VerifiedRegistrationIdentity{Subject: subject, Method: method, WeChatUnionID: "u-" + subject})))
				want := ""
				if method == "wechat" {
					want = "wechat"
				}
				assertStoredRegistrationMethod(t, f.db, id, want)
			})
		}
	})

	t.Run("wechat survives retry, later sign-in and linking", func(t *testing.T) {
		f := newRegistrationFixtureFor(t, "logto", config.ProvisioningLegacy)
		binding := f.start()
		evidence := f.evidence(binding, f.complete(binding, account.VerifiedRegistrationIdentity{
			Subject: registrationSubject, Name: "Ada", Method: "wechat", WeChatUnionID: "test-union",
		}))
		id := f.redeem(evidence)
		assertStoredRegistrationMethod(t, f.db, id, "wechat")
		if retry := f.redeem(evidence); retry != id {
			t.Fatal("retry changed the account")
		}
		assertStoredRegistrationMethod(t, f.db, id, "wechat")
		users := accountadapters.NewUsers(f.db)
		hmac, err := users.WeChatTrialIdentityHMAC(context.Background(), id)
		if err != nil || hmac == nil || *hmac == "" {
			t.Fatalf("redeem stored no WeChat trial identity: %v, %v", hmac, err)
		}
		storedHMAC := *hmac
		status, me := doJSON(t, http.MethodGet, f.url+"/api/me", f.token)
		if status != http.StatusOK || me["id"] != id {
			t.Fatalf("later sign-in = %d %v", status, me)
		}
		if _, ok := me["registrationMethod"]; ok {
			t.Fatalf("GET /api/me includes registrationMethod: %v", me)
		}
		hmac, err = users.WeChatTrialIdentityHMAC(context.Background(), id)
		if err != nil || hmac == nil || *hmac != storedHMAC {
			t.Fatalf("later sign-in changed the WeChat trial identity: got %v, %v; want %s", hmac, err, storedHMAC)
		}
		assertStoredRegistrationMethod(t, f.db, id, "wechat")
		plain := f.start()
		if again := f.redeem(f.evidence(plain, f.complete(plain, account.VerifiedRegistrationIdentity{Subject: registrationSubject}))); again != id {
			t.Fatal("a later registration without a method changed the account")
		}
		assertStoredRegistrationMethod(t, f.db, id, "wechat")
		assertRegistrationMethodVisible(t, f.url, f.adminToken, f.token, id, "wechat")
	})

	t.Run("compatibility provisioning stays unset", func(t *testing.T) {
		for _, provider := range []string{"clerk", "logto"} {
			t.Run(provider, func(t *testing.T) {
				f := newRegistrationFixtureFor(t, provider, config.ProvisioningLegacy)
				status, me := doJSON(t, http.MethodGet, f.url+"/api/me", f.token)
				id, _ := me["id"].(string)
				if status != http.StatusOK || id == "" {
					t.Fatalf("compatibility sign-in = %d %v", status, me)
				}
				if _, ok := me["registrationMethod"]; ok {
					t.Fatalf("compatibility account stored a method: %v", me)
				}
				assertStoredRegistrationMethod(t, f.db, id, "")
				identity := account.VerifiedRegistrationIdentity{Subject: registrationSubject, Method: "wechat", WeChatUnionID: "test-union"}
				if provider == "clerk" {
					identity.Email = "alice@example.test"
				}
				binding := f.start()
				if linked := f.redeem(f.evidence(binding, f.complete(binding, identity))); linked != id {
					t.Fatalf("registration linked to %q, want %q", linked, id)
				}
				assertStoredRegistrationMethod(t, f.db, id, "")
				assertRegistrationMethodVisible(t, f.url, f.adminToken, f.token, id, "")
			})
		}
	})

	t.Run("concurrent creates keep the winner", func(t *testing.T) {
		f := newRegistrationFixtureFor(t, "logto", config.ProvisioningExplicitOnly)
		withMethod := f.start()
		withoutMethod := f.start()
		const wechatName = "Wei Chen"
		const plainName = "Pat Lee"
		wechat := f.evidence(withMethod, f.complete(withMethod, account.VerifiedRegistrationIdentity{
			Subject: registrationSubject, Name: wechatName, Method: "wechat", WeChatUnionID: "test-union",
		}))
		plain := f.evidence(withoutMethod, f.complete(withoutMethod, account.VerifiedRegistrationIdentity{
			Subject: registrationSubject, Name: plainName, WeChatUnionID: "test-union",
		}))
		type reply struct {
			status int
			body   map[string]any
			err    error
		}
		results := make(chan reply, 2)
		for _, evidence := range []string{wechat, plain} {
			go func() {
				status, body, err := requestJSONBody(http.MethodPost, f.url+registrationPath, "", map[string]string{"provider": "logto", "evidence": evidence})
				results <- reply{status, body, err}
			}()
		}
		var id string
		for range cap(results) {
			redeemed := <-results
			got, _ := redeemed.body["id"].(string)
			if id == "" {
				id = got
			}
			if redeemed.err != nil || redeemed.status != http.StatusOK || got == "" || got != id {
				t.Fatalf("redemption = %+v, want winner %q", redeemed, id)
			}
		}
		user, ok, err := accountadapters.NewUsers(f.db).Get(context.Background(), id)
		if err != nil || !ok {
			t.Fatalf("creation profile: found=%v err=%v user=%+v", ok, err, user)
		}
		var want string
		switch user.Name {
		case wechatName:
			want = "wechat"
		case plainName:
			want = ""
		default:
			t.Fatalf("creation profile name %q matches neither attempt", user.Name)
		}
		assertStoredRegistrationMethod(t, f.db, id, want)
		if f.redeem(wechat) != id || f.redeem(plain) != id {
			t.Fatal("retry did not return the winner")
		}
		assertStoredRegistrationMethod(t, f.db, id, want)
		if err := f.db.Exec("INSERT INTO users (id, auth_subject, email, status) VALUES ('admin-row', ?, 'admin@example.test', 'active')", adminSub).Error; err != nil {
			t.Fatal(err)
		}
		status, me := doJSON(t, http.MethodGet, f.url+"/api/me", f.token)
		if status != http.StatusOK || me["id"] != id {
			t.Fatalf("later sign-in changed the winner: %d %v", status, me)
		}
		assertStoredRegistrationMethod(t, f.db, id, want)
		assertRegistrationMethodVisible(t, f.url, f.adminToken, f.token, id, want)
	})
}

// storedRegistrationMethod reads registration_method from the one account row.
// A nil result is SQL NULL. An empty string stays distinct, and zero or several
// rows fail the test.
func storedRegistrationMethod(t *testing.T, db *gorm.DB, userID string) *string {
	t.Helper()
	var rows []struct {
		RegistrationMethod *string
	}
	if err := db.Raw("SELECT registration_method FROM users WHERE id = ?", userID).Scan(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("accounts for %s = %d, want 1", userID, len(rows))
	}
	return rows[0].RegistrationMethod
}

// assertStoredRegistrationMethod requires that one account row. An empty want
// is SQL NULL, not an empty string.
func assertStoredRegistrationMethod(t *testing.T, db *gorm.DB, userID, want string) {
	t.Helper()
	got := storedRegistrationMethod(t, db, userID)
	if want == "" {
		if got != nil {
			t.Fatalf("registration_method = %q, want SQL NULL", *got)
		}
		return
	}
	if got == nil || *got != want {
		t.Fatalf("registration_method = %v, want %q", got, want)
	}
}

func assertRegistrationMethodVisible(t *testing.T, base, adminToken, userToken, userID, method string) {
	t.Helper()
	status, me := doJSON(t, http.MethodGet, base+"/api/me", userToken)
	if status != http.StatusOK {
		t.Fatalf("GET /api/me = %d %v", status, me)
	}
	if code, body := doJSON(t, http.MethodGet, base+"/api/admin/users", userToken); code != http.StatusForbidden {
		t.Fatalf("non-admin list = %d %v", code, body)
	}
	if code, body := doJSON(t, http.MethodGet, base+"/api/admin/users", ""); code != http.StatusUnauthorized {
		t.Fatalf("anonymous list = %d %v", code, body)
	}
	code, body := doJSON(t, http.MethodGet, base+"/api/admin/users?q="+url.QueryEscape(userID), adminToken)
	users, _ := body["users"].([]any)
	if code != http.StatusOK || len(users) != 1 {
		t.Fatalf("admin list = %d %v", code, body)
	}
	row := users[0].(map[string]any)
	if _, ok := row["email"]; !ok || row["id"] != userID || row["loginUserId"] == nil {
		t.Fatalf("list row dropped identity fields: %v", row)
	}
	got, present := row["registrationMethod"]
	if (method == "" && present) || (method != "" && (!present || got != method)) {
		t.Fatalf("list registrationMethod = %v, present=%v, want %q", got, present, method)
	}
	code, body = doJSON(t, http.MethodGet, base+"/api/admin/users/"+url.PathEscape(userID), adminToken)
	user, _ := body["user"].(map[string]any)
	if code != http.StatusOK || user["id"] != userID {
		t.Fatalf("detail = %d %v", code, body)
	}
	if _, ok := user["email"]; !ok {
		t.Fatalf("detail dropped identity fields: %v", user)
	}
	assertRegistrationMethodOmitted(t, me, user)
}

func TestRegistrationRedemptionRollsBackConsumptionFailureAndIsolatesGrantFailure(t *testing.T) {
	f := newRegistrationFixture(t)
	value := f.approveEmail()
	deletionSQL(t, f.db, "CREATE TRIGGER reject_consumption AFTER INSERT ON registration_consumptions BEGIN SELECT RAISE(FAIL, 'consumption failed'); END")
	status, body := f.requestRedemption(f.url, "clerk", value)
	assertRegistrationFailure(t, status, body, 500, "internal_error")
	f.assertRedemptionCounts(0, 0, 0)
	env := accountWelcomeEnv{metrics: f.metrics}
	env.assertTrialMetric(t, 0)

	deletionSQL(t, f.db, "DROP TRIGGER reject_consumption")
	deletionSQL(t, f.db, "CREATE TRIGGER reject_trial AFTER INSERT ON trial_grants BEGIN SELECT RAISE(FAIL, 'trial failed'); END")
	id := f.redeem(value)
	f.assertRedemptionCounts(1, 0, 1)
	env.assertTrialMetric(t, 0)
	if retry := f.redeem(value); retry != id {
		t.Fatalf("retry = %q, want %q", retry, id)
	}
}

func (f *registrationFixture) approveEmail() string {
	f.t.Helper()
	binding := f.start()
	return f.evidence(binding, f.complete(binding, account.VerifiedRegistrationIdentity{Subject: registrationSubject, Email: "alice@example.test"}))
}

func (f *registrationFixture) assertRedemptionCounts(users, trial, consumption int) {
	f.t.Helper()
	deletionCount(f.t, f.db, "SELECT count(*) FROM users", users)
	deletionCount(f.t, f.db, "SELECT count(*) FROM trial_grants", trial)
	deletionCount(f.t, f.db, "SELECT count(*) FROM credit_accounts", trial)
	deletionCount(f.t, f.db, "SELECT count(*) FROM registration_consumptions", consumption)
}
