//go:build integration

package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/billing/credit"
	"enx-api/config"
	"enx-api/email"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

const accountWelcomeBase = "https://setup.example"
const accountWelcomeEmail = "new-learner@example.com"

type welcomeRequest struct {
	key, payload string
	status       int
}

type accountWelcomeEnv struct {
	db       *gorm.DB
	cfg      *config.Config
	metrics  *metrics.Metrics
	sender   *email.Sender
	requests chan welcomeRequest
}

func newAccountWelcomeEnv(t *testing.T, firstStatus int) *accountWelcomeEnv {
	t.Helper()
	return newAccountWelcomeEnvWithReplyTo(t, firstStatus, "support@example.com")
}

func newAccountWelcomeEnvWithReplyTo(t *testing.T, firstStatus int, replyTo string) *accountWelcomeEnv {
	t.Helper()
	gin.SetMode(gin.TestMode)
	e := &accountWelcomeEnv{db: sqlitextest.Open(t), cfg: config.Default(), metrics: metrics.New(), requests: make(chan welcomeRequest, 16)}
	e.cfg.Account.WelcomeEmailEnabled = true
	e.cfg.Account.EmailHMACKey = "test-hmac"
	e.cfg.Credits.Trial.Amount = 100
	e.cfg.App.FrontendBaseURL = accountWelcomeBase + "/"
	e.cfg.Resend = config.Resend{APIKey: "test", From: "catglish@example.com", ReplyTo: replyTo}
	var nextStatus atomic.Int32
	nextStatus.Store(int32(firstStatus))
	resend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		payload, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		status := int(nextStatus.Swap(http.StatusOK))
		select {
		case e.requests <- welcomeRequest{r.Header.Get("Idempotency-Key"), string(payload), status}:
		default:
			t.Error("too many provider requests")
		}
		w.WriteHeader(status)
	}))
	t.Cleanup(resend.Close)
	e.sender = email.NewSenderAt(e.cfg.Resend, resend.URL)
	return e
}

func (e *accountWelcomeEnv) router() http.Handler {
	return setupRouterWithRecordingIndex(e.db, e.cfg, e.metrics, nil, nil, nil, nil, e.sender, nil, nil)
}

func (e *accountWelcomeEnv) clerkToken(t *testing.T, subject, address string) string {
	t.Helper()
	clerk := clerktest.NewEnv(t)
	e.cfg.Clerk = clerk.Config()
	return clerk.SignSessionToken(t, jwt.MapClaims{"sub": subject, "email": address})
}

func welcomeCall(t *testing.T, router http.Handler, method, path, token string, wantStatus int) {
	t.Helper()
	r := httptest.NewRequest(method, path, nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	if w.Code != wantStatus {
		t.Errorf("%s %s: got %d %s, want %d", method, path, w.Code, w.Body, wantStatus)
	}
}

func (e *accountWelcomeEnv) assertWelcomeCounts(t *testing.T, wantRows, wantRequests int) []schema.WelcomeDelivery {
	t.Helper()
	var rows []schema.WelcomeDelivery
	if err := e.db.Order("kind").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != wantRows || len(e.requests) != wantRequests {
		t.Fatalf("welcome events = %d, provider requests = %d, want %d and %d", len(rows), len(e.requests), wantRows, wantRequests)
	}
	return rows
}

func TestConcurrentAccountSignInsSendOneWelcome(t *testing.T) {
	e := newAccountWelcomeEnv(t, http.StatusOK)
	token := e.clerkToken(t, "concurrent-welcome", accountWelcomeEmail)
	router := e.router()
	const callers = 4
	allMissing := make(chan struct{})
	var missing atomic.Int32
	if err := e.db.Callback().Query().After("gorm:query").Register("wait_for_concurrent_signins", func(tx *gorm.DB) {
		if tx.Statement.Table != "users" || tx.RowsAffected != 0 {
			return
		}
		if missing.Add(1) == callers {
			close(allMissing)
		}
		select {
		case <-allMissing:
		case <-time.After(5 * time.Second):
			t.Error("sign-ins did not all reach account creation")
		}
	}); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	start := make(chan struct{})
	for range callers {
		wg.Go(func() {
			<-start
			welcomeCall(t, router, http.MethodGet, "/api/me", token, http.StatusOK)
		})
	}
	close(start)
	wg.Wait()
	welcomeCall(t, router, http.MethodGet, "/api/me", token, http.StatusOK)

	row := e.assertWelcomeCounts(t, 1, 1)[0]
	sent := <-e.requests
	if row.Kind != "account-welcome" || sent.key != "account-welcome/"+row.UserID || row.Key != sent.key || row.AcceptedAt == nil {
		t.Fatalf("event kind=%q key=%q user=%q accepted=%v, provider key=%q", row.Kind, row.Key, row.UserID, row.AcceptedAt, sent.key)
	}
	assertAccountWelcomeCopy(t, sent.payload, accountWelcomeBase+"/welcome", `"support@example.com"`,
		"Catglish is still in beta, and we’d love to hear how it works for you. If you run into a problem or would like support for another language, just reply to this email. You can also send feedback from the Catglish website or browser extension.")
}

func TestAccountWelcomeWithoutReplyToUsesWebsiteAndExtensionFeedback(t *testing.T) {
	e := newAccountWelcomeEnvWithReplyTo(t, http.StatusOK, "")
	e.cfg.App.FrontendBaseURL = "https://preview.example/reading&writing/"
	token := e.clerkToken(t, "welcome-without-reply-to", accountWelcomeEmail)
	welcomeCall(t, e.router(), http.MethodGet, "/api/me", token, http.StatusOK)

	e.assertWelcomeCounts(t, 1, 1)
	assertAccountWelcomeCopy(t, (<-e.requests).payload, "https://preview.example/reading&amp;writing/welcome", "",
		"Catglish is still in beta, and we’d love to hear how it works for you. If you run into a problem or would like support for another language, send feedback from the Catglish website or browser extension.")
}

func assertAccountWelcomeCopy(t *testing.T, payload, setupURL, replyToJSON, feedback string) {
	t.Helper()
	var mail struct {
		From    string
		To      []string
		Subject string
		HTML    string
		ReplyTo json.RawMessage `json:"reply_to"`
	}
	if err := json.Unmarshal([]byte(payload), &mail); err != nil {
		t.Fatal(err)
	}
	if mail.From != "catglish@example.com" || len(mail.To) != 1 || mail.To[0] != accountWelcomeEmail {
		t.Errorf("provider envelope: from=%q, to=%q", mail.From, mail.To)
	}
	if mail.Subject != "Welcome to Catglish" {
		t.Errorf("provider subject = %q, want Welcome to Catglish", mail.Subject)
	}
	if string(mail.ReplyTo) != replyToJSON {
		t.Errorf("provider reply_to JSON = %q, want %q", mail.ReplyTo, replyToJSON)
	}
	if replyToJSON == "" && strings.Contains(mail.HTML, "reply to this email") {
		t.Error("welcome email invites replies without a support Reply-To")
	}
	if strings.Count(mail.HTML, "<a ") != 1 {
		t.Errorf("expected one setup link in the welcome email: %s", mail.HTML)
	}
	for _, want := range []string{
		"Hi there,",
		"Thanks for signing up for Catglish!",
		"Catglish helps you read English articles and websites. Click a word once to look it up. If you get stuck on a sentence, get help in the side panel and keep reading on the same page.",
		"You can currently get explanations in English or Simplified Chinese. For a sentence, you can get a simpler English version or a Simplified Chinese translation.",
		"To get started, set up the extension and open a supported English article you’d like to read. Click the Catglish icon in your toolbar, choose <strong>Read with Catglish</strong>, and then click a word you’re curious about.",
		`href="` + setupURL + `"`,
		">Set up Catglish</a>",
		"<p>" + feedback + "</p>",
		"Happy reading,<br>The Catglish team",
	} {
		if !strings.Contains(mail.HTML, want) {
			t.Errorf("provider HTML lacks %q", want)
		}
	}
}

func TestAccountWelcomeDoesNotBackfillAnExistingAccount(t *testing.T) {
	e := newAccountWelcomeEnv(t, http.StatusOK)
	token := e.clerkToken(t, "existing-welcome", accountWelcomeEmail)
	e.cfg.Account.WelcomeEmailEnabled = false
	welcomeCall(t, e.router(), http.MethodGet, "/api/me", token, http.StatusOK)
	e.assertWelcomeCounts(t, 0, 0)
	e.cfg.Account.WelcomeEmailEnabled = true
	welcomeCall(t, e.router(), http.MethodGet, "/api/me", token, http.StatusOK)
	e.assertWelcomeCounts(t, 0, 0)
}

func TestAccountWelcomeSkipsBlankLogtoEmailWithoutBackfill(t *testing.T) {
	e := newAccountWelcomeEnv(t, http.StatusOK)
	issuer := clerktest.NewES384Issuer(t)
	logtoConfig(e.cfg, issuer)
	router := e.router()
	for _, address := range []string{"   ", accountWelcomeEmail} {
		token := issuer.Sign(t, jwt.MapClaims{"sub": "logto-welcome", "aud": "https://api.example", "client_id": "app-id", "email": address, "wechat_unionid": "welcome-union"})
		welcomeCall(t, router, http.MethodGet, "/api/me", token, http.StatusOK)
		e.assertWelcomeCounts(t, 0, 0)
	}
}

func (e *accountWelcomeEnv) assertTrial(t *testing.T, subject string, want int64) {
	t.Helper()
	var user sqlitex.User
	if err := e.db.Where("auth_subject = ?", subject).First(&user).Error; err != nil {
		t.Fatal(err)
	}
	balance, _, err := credit.NewLedger(e.db).Trial(t.Context(), user.Id)
	if err != nil || balance != want {
		t.Fatalf("trial balance = %d (%v), want %d", balance, err, want)
	}
	var records int64
	wantGrants := int64(0)
	if want > 0 {
		wantGrants = 1
	}
	if err := e.db.Model(&schema.TrialGrant{}).Where("user_id = ?", user.Id).Count(&records).Error; err != nil || records != wantGrants {
		t.Fatalf("trial grant records = %d (%v), want %d", records, err, wantGrants)
	}
	e.assertTrialMetric(t, wantGrants)
}

func (e *accountWelcomeEnv) assertTrialMetric(t *testing.T, want int64) {
	t.Helper()
	w := httptest.NewRecorder()
	e.metrics.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if line := "enx_trial_grants_total " + strconv.FormatInt(want, 10) + "\n"; !strings.Contains(w.Body.String(), line) {
		t.Errorf("metrics lack %q", line)
	}
}

func TestAccountWelcomeAndTrialFailuresAreIsolated(t *testing.T) {
	for _, tc := range []struct {
		table    string
		trial    int64
		welcomes int
	}{
		{"welcome_deliveries", 100, 0},
		{"credit_transactions", 0, 1},
	} {
		t.Run(tc.table, func(t *testing.T) {
			e := newAccountWelcomeEnv(t, http.StatusOK)
			const subject = "hook-failure-welcome"
			token := e.clerkToken(t, subject, accountWelcomeEmail)
			// FAIL leaves earlier writes in the statement intact until the hook's savepoint rolls back.
			if err := e.db.Exec("CREATE TRIGGER fail_hook AFTER INSERT ON " + tc.table +
				" BEGIN SELECT RAISE(FAIL, 'hook failed'); END").Error; err != nil {
				t.Fatal(err)
			}
			welcomeCall(t, e.router(), http.MethodGet, "/api/me", token, http.StatusOK)
			e.assertTrial(t, subject, tc.trial)
			e.assertWelcomeCounts(t, tc.welcomes, tc.welcomes)
		})
	}
}

func TestAccountWelcomeAndTrialDoNotEscapeFailedCommit(t *testing.T) {
	e := newAccountWelcomeEnv(t, http.StatusOK)
	const subject = "rollback-welcome"
	token := e.clerkToken(t, subject, accountWelcomeEmail)
	queued := false
	if err := e.db.Callback().Create().After("gorm:create").Register("rollback_account_creation", func(tx *gorm.DB) {
		if tx.Statement.Table == "welcome_deliveries" && tx.RowsAffected == 1 {
			queued = true
			if err := tx.Statement.ConnPool.(gorm.TxCommitter).Rollback(); err != nil {
				t.Error(err)
			}
		}
	}); err != nil {
		t.Fatal(err)
	}

	welcomeCall(t, e.router(), http.MethodGet, "/api/me", token, http.StatusInternalServerError)
	var users int64
	if err := e.db.Model(&sqlitex.User{}).Where("auth_subject = ?", subject).Count(&users).Error; err != nil || users != 0 || !queued {
		t.Fatalf("welcome insert observed=%t, stored users=%d (%v)", queued, users, err)
	}
	e.assertWelcomeCounts(t, 0, 0)
	e.assertTrialMetric(t, 0)
}

func TestConfiguredAccountWelcomeWorkerRetriesOriginalRequest(t *testing.T) {
	e := newAccountWelcomeEnv(t, http.StatusServiceUnavailable)
	const subject = "retry-welcome"
	token := e.clerkToken(t, subject, accountWelcomeEmail)
	welcomeCall(t, e.router(), http.MethodGet, "/api/me", token, http.StatusOK)
	e.assertTrial(t, subject, 100)
	row := e.assertWelcomeCounts(t, 1, 1)[0]
	failed := <-e.requests
	if row.AcceptedAt != nil || row.ReservedUntil == nil || failed.status != http.StatusServiceUnavailable {
		t.Fatal("failed provider request did not leave a retryable welcome event")
	}
	clock := func() time.Time { return time.UnixMilli(*row.ReservedUntil) }
	NewAccountWelcomeMailer(e.db, e.cfg, e.sender, clock).DeliverPending(t.Context())
	row = e.assertWelcomeCounts(t, 1, 1)[0]
	retried := <-e.requests
	if row.AcceptedAt == nil || retried.status != http.StatusOK || retried.key != failed.key || retried.payload != failed.payload {
		t.Errorf("retry did not accept the original request: first=%+v retry=%+v", failed, retried)
	}
}

func TestSignInThenAuthenticatedBetaClaimSendDistinctWelcomes(t *testing.T) {
	e := newAccountWelcomeEnv(t, http.StatusOK)
	const telegram = "https://t.me/+example-invite"
	e.cfg.Beta.WelcomeEmailEnabled = true
	e.cfg.Beta.TelegramGroupURL = telegram
	e.cfg.App.FrontendBaseURL = accountWelcomeBase
	token := e.clerkToken(t, "beta-and-account-welcome", accountWelcomeEmail)
	router := e.router()
	program := schema.BetaProgram{Name: "Spring", JoinCredits: 100}
	if err := e.db.Create(&program).Error; err != nil {
		t.Fatal(err)
	}
	link := schema.BetaInviteLink{ProgramId: program.Id, Token: "test-invite", MaxClaims: 5}
	if err := e.db.Create(&link).Error; err != nil {
		t.Fatal(err)
	}

	welcomeCall(t, router, http.MethodGet, "/api/me", token, http.StatusOK)
	welcomeCall(t, router, http.MethodPost, "/api/beta/invites/"+link.Token+"/claim", token, http.StatusOK)

	rows := e.assertWelcomeCounts(t, 2, 2)
	accountMail, betaMail := <-e.requests, <-e.requests
	if accountMail.key == betaMail.key || rows[0].UserID != rows[1].UserID {
		t.Fatalf("account and Beta welcome must have distinct keys for the same user, got %+v", rows)
	}
	for i, req := range []welcomeRequest{accountMail, betaMail} {
		if rows[i].AcceptedAt == nil || req.status != http.StatusOK || req.key != rows[i].Key ||
			!strings.Contains(req.payload, accountWelcomeBase+"/welcome") ||
			!strings.Contains(req.payload, accountWelcomeEmail) ||
			strings.Contains(req.payload, telegram) != (i == 1) {
			t.Errorf("unexpected welcome request %d: %+v", i, req)
		}
	}
}
