package httpapi_test

import (
	"encoding/json"
	"fmt"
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
	"enx-api/config"
	"enx-api/email"
	"enx-api/platform/logger"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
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
	mu     sync.Mutex
	bodies []map[string]any
	status int
	hang   bool
}

func newFakeResend(t *testing.T) *fakeResend {
	t.Helper()
	f := &fakeResend{status: http.StatusOK}
	done := make(chan struct{})
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		f.bodies = append(f.bodies, body)
		status, hang := f.status, f.hang
		f.mu.Unlock()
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
	mailer := adapters.NewWelcomeMailer(email.NewSenderAt(cfg, resend.URL), betaCfg, baseURL)
	svc := beta.NewService(adapters.NewStore(db, account.NewEmailHMAC("k"), func() time.Time { return at }), func() time.Time { return at }).
		WithWelcome(mailer, 200*time.Millisecond)
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set("user_id", c.GetHeader("X-User")) })
	httpapi.NewHandler(svc).Register(r)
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

			code, body, _ := e.do(t, "POST", "/beta/invites/tok/claim", "u1")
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

	e.do(t, "POST", "/beta/invites/tok/claim", "u1")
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

	e.do(t, "POST", "/beta/invites/tok/claim", "u1")
	e.do(t, "POST", "/beta/invites/tok/claim", "u1")
	e.do(t, "POST", "/beta/invites/nope/claim", "u1")
	if n := len(resend.requests()); n != 1 {
		t.Errorf("requests = %d, want 1", n)
	}
}

func TestConcurrentDuplicateClaimsSendOneEmail(t *testing.T) {
	resend := newFakeResend(t)
	e := welcomeEnv(t, resend, resendCfg(), enabled(telegram))

	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); e.do(t, "POST", "/beta/invites/tok/claim", "u1") }()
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

	code, _, _ := e.do(t, "POST", "/beta/invites/tok/claim", "u1")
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

			code, body, _ := e.do(t, "POST", "/beta/invites/tok/claim", "u1")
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

			code, _, _ := e.do(t, "POST", "/beta/invites/tok/claim", "u1")
			if code != 200 {
				t.Fatalf("claim = %d", code)
			}
			if n := len(resend.requests()); n != 0 {
				t.Errorf("requests = %d, want 0", n)
			}
			if got := lines(); len(got) != 0 {
				t.Errorf("logged %v, want nothing", got)
			}
		})
	}
}
