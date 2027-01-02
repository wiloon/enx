package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/beta"
	"enx-api/beta/adapters"
	"enx-api/beta/httpapi"
	"enx-api/billing/deletion"
	"enx-api/config"
	"enx-api/email"
	"enx-api/middleware"
	"enx-api/platform/logger"
	"enx-api/repo"
	"enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
	"gorm.io/gorm"
)

const (
	memberEmail = "member@example.com"
	baseURL     = "https://catglish.example"
	telegram    = "https://t.me/catglish_beta"
)

// fakeResend records every request body; status is the reply, hang makes it
// block until the client gives up.
type fakeResend struct {
	*httptest.Server
	mu                         sync.Mutex
	bodies                     []map[string]any
	keys                       []string
	status                     int
	hang                       bool
	loseFirst                  bool
	delivered                  map[string]string
	onFirst                    func()
	retryStarted, retryRelease chan struct{}
}

func newFakeResend(t *testing.T) *fakeResend {
	t.Helper()
	f := &fakeResend{status: http.StatusOK, delivered: make(map[string]string)}
	done := make(chan struct{})
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		payload, err := io.ReadAll(r.Body)
		var body map[string]any
		if err != nil || json.Unmarshal(payload, &body) != nil {
			t.Error("invalid Resend request body")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		key := r.Header.Get("Idempotency-Key")
		f.mu.Lock()
		f.bodies = append(f.bodies, body)
		f.keys = append(f.keys, key)
		status, hang, n := f.status, f.hang, len(f.keys)
		if f.loseFirst {
			if key == "" || strings.Contains(key, memberEmail) {
				t.Errorf("invalid idempotency key %q", key)
				status = http.StatusBadRequest
			} else if old, ok := f.delivered[key]; ok && old != string(payload) {
				t.Error("retry changed the frozen request")
				status = http.StatusConflict
			} else {
				f.delivered[key] = string(payload)
			}
		}
		f.mu.Unlock()
		if f.loseFirst && n == 1 {
			f.onFirst()
			conn, _, err := http.NewResponseController(w).Hijack()
			if err != nil {
				t.Errorf("drop accepted response: %v", err)
				return
			}
			_ = conn.Close()
			return
		}
		if f.retryStarted != nil && n == 2 {
			close(f.retryStarted)
			select {
			case <-f.retryRelease:
			case <-r.Context().Done():
			}
		}
		if hang {
			select {
			case <-done:
			case <-r.Context().Done():
			}
			return
		}
		w.WriteHeader(status)
		_, _ = fmt.Fprintf(w, `{"message":"provider says %s"}`, memberEmail)
	}))
	t.Cleanup(func() { close(done); f.Close() })
	return f
}

func (f *fakeResend) requests() []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]map[string]any(nil), f.bodies...)
}

// welcomeEnv wires the claim endpoint with the welcome email sent through resend.
func welcomeEnv(t *testing.T, resend *fakeResend, cfg config.Resend, betaCfg config.Beta) env {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := sqlitextest.Open(t)
	mailer := adapters.NewWelcomeMailer(db, email.NewSenderAt(cfg, resend.URL), betaCfg, baseURL, func() time.Time { return at })
	svc := beta.NewService(adapters.NewStore(db, account.NewEmailHMAC("k"), func() time.Time { return at }).WithWelcome(mailer), func() time.Time { return at })
	if mailer != nil {
		svc.WithWelcome(mailer, 200*time.Millisecond)
	}
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set("user_id", c.GetHeader("X-User")) })
	httpapi.NewHandler(svc).Register(r.Group("/api"))
	e := env{db, r}
	e.user(t, "u1", memberEmail)
	e.link(t, "tok", nil)
	return e
}

func enabled(telegramURL string) config.Beta {
	return config.Beta{WelcomeEmailEnabled: true, TelegramGroupURL: telegramURL}
}

func resendCfg() config.Resend {
	return config.Resend{APIKey: "re_key", From: "Catglish <no-reply@catglish.com>", ReplyTo: "support@catglish.com"}
}

func logLines(t *testing.T) func() []string {
	t.Helper()
	core, logs := observer.New(zap.DebugLevel)
	t.Cleanup(logger.Swap(zap.New(core).Sugar()))
	return func() []string {
		var out []string
		for _, e := range logs.All() {
			out = append(out, e.Level.String()+" "+e.Message)
		}
		return out
	}
}

func TestClaimSendsOneWelcomeEmail(t *testing.T) {
	for _, tc := range []struct {
		name         string
		days         int64
		want, absent string
	}{
		{"never", 0, "These credits never expire.", "valid for"},
		{"days", 30, "These credits are valid for 30 days after you join.", "These credits never expire."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resend := newFakeResend(t)
			e := welcomeEnv(t, resend, resendCfg(), enabled(telegram))
			if err := e.db.Model(&sqlitex.BetaProgram{}).Where("1 = 1").Update("join_credits_expiry_days", tc.days).Error; err != nil {
				t.Fatal(err)
			}

			code, body, _ := e.do(t, "POST", "/api/beta/invites/tok/claim", "u1")
			if code != 200 || body["success"] != true {
				t.Fatalf("claim = %d %v", code, body)
			}
			reqs := resend.requests()
			if len(reqs) != 1 {
				t.Fatalf("requests = %d, want 1", len(reqs))
			}
			m := reqs[0]
			if m["from"] != "Catglish <no-reply@catglish.com>" || m["reply_to"] != "support@catglish.com" {
				t.Errorf("from/reply_to = %v / %v", m["from"], m["reply_to"])
			}
			if to, _ := m["to"].([]any); len(to) != 1 || to[0] != memberEmail {
				t.Errorf("to = %v", m["to"])
			}
			text := fmt.Sprint(m["subject"], m["html"], m["text"])
			for _, want := range []string{
				"Alpha tok", "500", tc.want,
				baseURL + "/welcome", baseURL + "/beta", telegram, "support@catglish.com",
				"When Catglish launches paid plans, beta testers will get a founding-member thank-you.",
			} {
				if !strings.Contains(text, want) {
					t.Errorf("email lacks %q:\n%s", want, text)
				}
			}
			if strings.Contains(text, tc.absent) {
				t.Errorf("email must not contain %q:\n%s", tc.absent, text)
			}
			var n int64
			e.db.Model(&sqlitex.CreditTransaction{}).Where("type = ?", "GRANT_BETA").Count(&n)
			if n != 1 {
				t.Errorf("GRANT_BETA rows = %d", n)
			}
		})
	}
}

func TestWelcomeEmailWithoutTelegramLinkLeavesTheLineOut(t *testing.T) {
	resend := newFakeResend(t)
	e := welcomeEnv(t, resend, resendCfg(), enabled(""))

	e.do(t, "POST", "/api/beta/invites/tok/claim", "u1")
	reqs := resend.requests()
	if len(reqs) != 1 {
		t.Fatalf("requests = %d, want 1", len(reqs))
	}
	if text := fmt.Sprint(reqs[0]["html"], reqs[0]["text"]); strings.Contains(strings.ToLower(text), "telegram") {
		t.Errorf("email mentions Telegram:\n%s", text)
	}
}

func TestRepeatedAndRefusedClaimsSendNothingMore(t *testing.T) {
	resend := newFakeResend(t)
	e := welcomeEnv(t, resend, resendCfg(), enabled(telegram))

	checkClaim := func(token string, want int) {
		t.Helper()
		if code, body, _ := e.do(t, "POST", "/api/beta/invites/"+token+"/claim", "u1"); code != want {
			t.Fatalf("claim %q = %d %v, want %d", token, code, body, want)
		}
	}
	checkClaim("tok", 200)
	checkClaim("tok", 409)
	checkClaim("nope", 404)
	var program sqlitex.BetaProgram
	if err := e.db.First(&program).Error; err != nil {
		t.Fatal(err)
	}
	now := func() time.Time { return at }
	admin := newAdminEnvClock(t, e.db, 1000, now)
	for _, action := range []string{"end", "archive", "restore"} {
		if code, body := admin.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/%s", program.Id, action), nil); code != 200 {
			t.Fatalf("%s = %d %v", action, code, body)
		}
	}
	checkClaim("tok", 409)
	assertWelcomeCounts(t, e, 1, 1)
	e.link(t, "other", nil)
	checkClaim("other", 200)
	assertWelcomeCounts(t, e, 2, 2)
	if keys := resend.keys; len(keys) != 2 || keys[0] == "" || keys[1] == "" || keys[0] == keys[1] {
		t.Fatalf("expected two distinct provider keys, got %q", keys)
	}
}

func assertWelcomeCounts(t *testing.T, e env, events, grants int64) {
	t.Helper()
	var n int64
	if err := e.db.Table("welcome_deliveries").Count(&n).Error; err != nil || n != events {
		t.Fatalf("welcome events = %d, want %d (err: %v)", n, events, err)
	}
	if err := e.db.Model(&sqlitex.CreditTransaction{}).Where("type = ?", "GRANT_BETA").Count(&n).Error; err != nil || n != grants {
		t.Fatalf("GRANT_BETA rows = %d, want %d (err: %v)", n, grants, err)
	}
}

func TestConcurrentDuplicateClaimsSendOneEmail(t *testing.T) {
	resend := newFakeResend(t)
	e := welcomeEnv(t, resend, resendCfg(), enabled(telegram))

	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); e.do(t, "POST", "/api/beta/invites/tok/claim", "u1") }()
	}
	wg.Wait()
	if n := len(resend.requests()); n != 1 {
		t.Errorf("requests = %d, want 1", n)
	}
}

func TestRolledBackClaimSendsNothing(t *testing.T) {
	resend := newFakeResend(t)
	e := welcomeEnv(t, resend, resendCfg(), enabled(telegram))
	e.db.Exec("INSERT INTO account_deletion_gates (user_id, state, started_at, updated_at) VALUES ('u1', 'in_progress', 1, 1)")

	code, _, _ := e.do(t, "POST", "/api/beta/invites/tok/claim", "u1")
	if code != 503 {
		t.Fatalf("claim = %d, want 503", code)
	}
	if n := len(resend.requests()); n != 0 {
		t.Errorf("requests = %d, want 0", n)
	}
}

func TestFailingSendKeepsTheClaimAndLogsOneError(t *testing.T) {
	tests := []struct {
		name  string
		cfg   func(*config.Resend)
		serve func(*fakeResend)
	}{
		{name: "provider error", serve: func(f *fakeResend) { f.status = 500 }},
		{name: "timeout", serve: func(f *fakeResend) { f.hang = true }},
		{name: "missing key", cfg: func(c *config.Resend) { c.APIKey = "" }},
		{name: "missing sender", cfg: func(c *config.Resend) { c.From = "" }},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			resend := newFakeResend(t)
			if tc.serve != nil {
				tc.serve(resend)
			}
			cfg := resendCfg()
			if tc.cfg != nil {
				tc.cfg(&cfg)
			}
			e := welcomeEnv(t, resend, cfg, enabled(telegram))
			lines := logLines(t)

			code, body, _ := e.do(t, "POST", "/api/beta/invites/tok/claim", "u1")
			if code != 200 || body["success"] != true {
				t.Fatalf("claim = %d %v", code, body)
			}
			var links []sqlitex.BetaInviteLink
			e.db.Find(&links)
			var members, grants int64
			e.db.Model(&sqlitex.BetaMembership{}).Count(&members)
			e.db.Model(&sqlitex.CreditTransaction{}).Where("type = ?", "GRANT_BETA").Count(&grants)
			if links[0].ClaimCount != 1 || members != 1 || grants != 1 {
				t.Errorf("claim_count/members/grants = %d/%d/%d", links[0].ClaimCount, members, grants)
			}
			got := lines()
			errs := 0
			for _, l := range got {
				if strings.HasPrefix(l, "error ") {
					errs++
				}
				if strings.Contains(l, memberEmail) || strings.Contains(l, "provider says") {
					t.Errorf("log leaks: %s", l)
				}
			}
			if errs != 1 {
				t.Errorf("error lines = %d, want 1: %v", errs, got)
			}
		})
	}
}

func TestDisabledWelcomeEmailMakesNoRequest(t *testing.T) {
	for _, link := range []string{"", telegram} {
		t.Run("telegram link "+link, func(t *testing.T) {
			resend := newFakeResend(t)
			e := welcomeEnv(t, resend, resendCfg(), config.Beta{TelegramGroupURL: link})
			lines := logLines(t)

			code, _, _ := e.do(t, "POST", "/api/beta/invites/tok/claim", "u1")
			if code != 200 {
				t.Fatalf("claim = %d", code)
			}
			if n := len(resend.requests()); n != 0 {
				t.Errorf("requests = %d, want 0", n)
			}
			if got := lines(); len(got) != 0 {
				t.Errorf("logged %v, want nothing", got)
			}
			db := reopenWelcomeDB(t, e.db)
			var members int64
			if err := db.Model(&sqlitex.BetaMembership{}).Count(&members).Error; err != nil || members != 1 {
				t.Fatalf("committed memberships = %d, want 1 (err: %v)", members, err)
			}
			mailer := adapters.NewWelcomeMailer(db, email.NewSenderAt(resendCfg(), resend.URL), enabled(link), baseURL, time.Now)
			mailer.DeliverPending(context.Background())
			if n := len(resend.requests()); n != 0 {
				t.Fatalf("enabling after restart made %d provider requests", n)
			}
			assertWelcomeCounts(t, e, 0, 1)
		})
	}
}

func reopenWelcomeDB(t *testing.T, db *gorm.DB) *gorm.DB {
	t.Helper()
	var path string
	if err := db.Raw("SELECT file FROM pragma_database_list WHERE name = 'main'").Scan(&path).Error; err != nil {
		t.Fatal(err)
	}
	reopened, err := sqlitex.InitWithLogLevel(path, "warn")
	if err != nil {
		t.Fatal(err)
	}
	conn, err := reopened.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return reopened
}

func TestWelcomeRetryAfterLostResponseAndRestart(t *testing.T) {
	resend := newFakeResend(t)
	e := welcomeEnv(t, resend, resendCfg(), enabled(telegram))
	resend.loseFirst = true
	resend.retryStarted, resend.retryRelease = make(chan struct{}), make(chan struct{}, 1)
	resend.onFirst = func() {
		var event schema.WelcomeDelivery
		if err := e.db.Take(&event).Error; err != nil || event.FirstAttemptAt == nil || *event.FirstAttemptAt != at.UnixMilli() {
			t.Errorf("first attempt time was not committed before HTTP: %v", err)
		}
	}
	if code, body, _ := e.do(t, "POST", "/api/beta/invites/tok/claim", "u1"); code != 200 {
		t.Fatal(code, body)
	}
	var member schema.BetaMembership
	if err := e.db.Take(&member).Error; err != nil {
		t.Fatal(err)
	}
	db := reopenWelcomeDB(t, e.db)
	cfg := resendCfg()
	cfg.From, cfg.ReplyTo = "new@example.com", "new-reply@example.com"
	newWorker := func(db *gorm.DB) *adapters.WelcomeMailer {
		return adapters.NewWelcomeMailer(db, email.NewSenderAt(cfg, resend.URL), enabled(""), "https://new.example", func() time.Time {
			return at.Add(time.Hour)
		})
	}
	first, second := newWorker(db), newWorker(e.db)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		first.DeliverPending(ctx)
	}()
	select {
	case <-resend.retryStarted:
	case <-finished:
		t.Fatal("restart pass did not retry the uncertain delivery")
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	second.DeliverPending(ctx)
	// The immediate claim path goes straight to the reservation transaction.
	if err := second.SendWelcome(ctx, member.Id); err != nil {
		t.Errorf("competing send: %v", err)
	}
	resend.retryRelease <- struct{}{}
	<-finished
	first.DeliverPending(ctx)
	if len(resend.keys) != 2 || resend.keys[0] != resend.keys[1] || len(resend.delivered) != 1 {
		t.Fatalf("provider keys = %q, deliveries = %d", resend.keys, len(resend.delivered))
	}
	var event schema.WelcomeDelivery
	if err := db.Take(&event).Error; err != nil || event.AcceptedAt == nil || event.FirstAttemptAt == nil || *event.FirstAttemptAt != at.UnixMilli() {
		t.Fatalf("retry did not record acceptance and retain the original attempt time: %v", err)
	}
}

func TestWelcomeRetryStopsAtOriginalDeadline(t *testing.T) {
	resend := newFakeResend(t)
	resend.status = http.StatusInternalServerError
	e := welcomeEnv(t, resend, resendCfg(), enabled(telegram))
	if code, body, _ := e.do(t, "POST", "/api/beta/invites/tok/claim", "u1"); code != 200 {
		t.Fatal(code, body)
	}
	now := at.Add(23 * time.Hour)
	mailer := adapters.NewWelcomeMailer(e.db, email.NewSenderAt(resendCfg(), resend.URL), enabled(telegram), baseURL, func() time.Time { return now })
	mailer.DeliverPending(context.Background())
	if n := len(resend.requests()); n != 2 {
		t.Fatalf("requests before deadline = %d, want 2", n)
	}
	now = at.Add(24 * time.Hour)
	mailer.DeliverPending(context.Background())
	if n := len(resend.requests()); n != 2 {
		t.Fatalf("requests at deadline = %d, want 2", n)
	}
}

type welcomeClerk struct {
	account.ExternalIdentity
	deleteUser func()
}

func (c welcomeClerk) DeleteUser(context.Context, string) error {
	c.deleteUser()
	return nil
}

func claimPendingWelcome(t *testing.T, resend *fakeResend) env {
	t.Helper()
	cfg := resendCfg()
	cfg.APIKey = ""
	e := welcomeEnv(t, resend, cfg, enabled(telegram))
	if code, body, _ := e.do(t, "POST", "/api/beta/invites/tok/claim", "u1"); code != 200 {
		t.Fatal(code, body)
	}
	assertWelcomeCounts(t, e, 1, 1)
	if n := len(resend.requests()); n != 0 {
		t.Fatalf("queued claim made %d provider requests", n)
	}
	return e
}

func TestAccountDeletionPurgesQueuedWelcome(t *testing.T) {
	for _, coordinated := range []bool{false, true} {
		t.Run(fmt.Sprintf("coordinated=%t", coordinated), func(t *testing.T) {
			resend := newFakeResend(t)
			e := claimPendingWelcome(t, resend)
			if err := sqlitex.InitializeBillingSchema(e.db); err != nil {
				t.Fatal(err)
			}
			now := func() time.Time { return at }
			mailer := adapters.NewWelcomeMailer(e.db, email.NewSenderAt(resendCfg(), resend.URL), enabled(telegram), baseURL, now)
			clerk := welcomeClerk{deleteUser: func() {
				if coordinated {
					mailer.DeliverPending(context.Background())
				}
			}}
			hash := account.NewEmailHMAC("k")
			svc := account.NewService(repo.Accounts{}, repo.TrialGrants{Hash: hash.Of}, clerk, nil, middleware.AdminAllowlist{}, hash, now).
				WithDeletionChecker(deletion.New(repo.SubscriptionOwners{}, nil))
			if coordinated {
				svc.WithDeletionCoordinator(repo.AccountDeletions{})
			}
			if err := svc.DeleteOwn(context.Background(), "u1", "DELETE"); err != nil {
				t.Fatal(err)
			}
			mailer.DeliverPending(context.Background())
			assertWelcomeCounts(t, e, 0, 1)
			if n := len(resend.requests()); n != 0 {
				t.Fatalf("deleting account made %d provider requests", n)
			}
		})
	}
}
