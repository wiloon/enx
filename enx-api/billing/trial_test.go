package billing

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"enx-api/billing/credit"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	"gorm.io/gorm"
)

func TestTrialGrantGrantsOnceAndCountsIt(t *testing.T) {
	db := sqlitextest.Open(t)
	seedUser(t, db, "u-trial-hook")
	ctx := context.Background()
	grants := 0
	g := TrialGrant{Amount: 100, TTL: 7 * 24 * time.Hour, EmailHMAC: fakeHMAC, Observe: func() { grants++ }}

	for i := 0; i < 2; i++ {
		if err := runNewUserHook(t, db, g, "u-trial-hook", "hook@example.com"); err != nil {
			t.Fatalf("NewUser: %v", err)
		}
	}

	got, err := credit.NewLedger(db).Balance(ctx, "u-trial-hook")
	if err != nil {
		t.Fatalf("Balance: %v", err)
	}
	if got != 100 {
		t.Fatalf("Balance = %d, want 100", got)
	}
	if grants != 1 {
		t.Fatalf("observed grants = %d, want 1", grants)
	}
}

func TestTrialGrantZeroAmountGrantsNothing(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := context.Background()
	g := TrialGrant{Amount: 0, TTL: time.Hour, EmailHMAC: fakeHMAC, Observe: func() { t.Fatal("a zero-amount trial must not be counted") }}

	if err := runNewUserHook(t, db, g, "u-trial-off", "off@example.com"); err != nil {
		t.Fatalf("NewUser: %v", err)
	}
	got, err := credit.NewLedger(db).Balance(ctx, "u-trial-off")
	if err != nil {
		t.Fatalf("Balance: %v", err)
	}
	if got != 0 {
		t.Fatalf("Balance = %d, want 0", got)
	}
}

// ADR-062 Decision 3: the email decides, so a second account with the same
// email (case and spaces aside, which the HMAC folds) gets no trial.
func TestTrialGrantSkipsAnEmailThatAlreadyHadATrial(t *testing.T) {
	db := sqlitextest.Open(t)
	seedUser(t, db, "u-trial-email-1")
	seedUser(t, db, "u-trial-email-2")
	ctx := context.Background()
	hmac := func(email string) string { return "h:" + strings.ToLower(strings.TrimSpace(email)) }
	g := TrialGrant{Amount: 100, TTL: time.Hour, EmailHMAC: hmac}

	if err := runNewUserHook(t, db, g, "u-trial-email-1", "again@example.com"); err != nil {
		t.Fatalf("NewUser: %v", err)
	}
	if err := runNewUserHook(t, db, g, "u-trial-email-2", " Again@Example.com "); err != nil {
		t.Fatalf("NewUser: %v", err)
	}
	got, err := credit.NewLedger(db).Balance(ctx, "u-trial-email-2")
	if err != nil {
		t.Fatalf("Balance: %v", err)
	}
	if got != 0 {
		t.Fatalf("Balance = %d, want 0 for a re-registered email", got)
	}
}

func TestTrialGrantWithoutAnEmailGrantsNothing(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := context.Background()
	g := TrialGrant{Amount: 100, TTL: time.Hour, EmailHMAC: fakeHMAC,
		Observe: func() { t.Fatal("no email, no trial") }}

	if err := runNewUserHook(t, db, g, "u-trial-no-email", ""); err != nil {
		t.Fatalf("NewUser: %v", err)
	}
	got, err := credit.NewLedger(db).Balance(ctx, "u-trial-no-email")
	if err != nil {
		t.Fatalf("Balance: %v", err)
	}
	if got != 0 {
		t.Fatalf("Balance = %d, want 0", got)
	}
}

// runNewUserHook runs g as enx does: inside a transaction, calling the
// after-commit callback once that transaction has committed.
func runNewUserHook(t *testing.T, db *gorm.DB, g TrialGrant, userID, email string) error {
	t.Helper()
	var afterCommit func()
	err := db.Transaction(func(tx *gorm.DB) error {
		var err error
		afterCommit, err = g.NewUser(context.Background(), tx, userID, email)
		return err
	})
	if err == nil && afterCommit != nil {
		afterCommit()
	}
	return err
}

// fakeHMAC stands in for account.EmailHMAC: "" for a blank email.
func fakeHMAC(email string) string {
	if strings.TrimSpace(email) == "" {
		return ""
	}
	return "h:" + email
}

func TestMeReportsTrial(t *testing.T) {
	db := sqlitextest.Open(t)
	userID := "u-me-trial"
	seedUser(t, db, userID)
	before := time.Now()
	if err := db.Transaction(func(tx *gorm.DB) error {
		_, err := credit.GrantTrialTx(tx, userID, "h:"+userID, 100, 7*24*time.Hour)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// Opening another fixture must not change which trial the handler reads.
	sqlitextest.Open(t)
	h := newTestBillingHandler(credit.NewLedger(db), nil, "https://example.com", testStripe())
	w := doRequest(t, http.MethodGet, "/billing/me", h.Me, userID, ``)
	if w.Code != http.StatusOK {
		t.Fatalf("status: got %d want 200, body=%s", w.Code, w.Body.String())
	}
	var body struct {
		Credits struct {
			TrialBalance   int64  `json:"trialBalance"`
			TrialExpiresAt *int64 `json:"trialExpiresAt"`
		} `json:"credits"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Credits.TrialBalance != 100 {
		t.Fatalf("trialBalance = %d, want 100", body.Credits.TrialBalance)
	}
	want := before.Add(7 * 24 * time.Hour).Unix()
	if body.Credits.TrialExpiresAt == nil || *body.Credits.TrialExpiresAt < want || *body.Credits.TrialExpiresAt > want+5 {
		t.Fatalf("trialExpiresAt = %v, want about %d", body.Credits.TrialExpiresAt, want)
	}
}

// ADR-123 Decision 4: /billing/me reports the unexpired beta pool and its
// expiry, and 0 / null once the pool is expired or when there is none.
func TestMeReportsBetaPool(t *testing.T) {
	db := sqlitextest.Open(t)
	live, past := time.Now().Add(time.Hour).Unix(), time.Now().Add(-time.Second).Unix()
	for _, a := range []sqlitex.CreditAccount{
		{UserId: "u-me-beta", BetaBalance: 30, BetaExpiresAt: &live, UpdatedAt: 1},
		{UserId: "u-me-beta-expired", BetaBalance: 30, BetaExpiresAt: &past, UpdatedAt: 1},
	} {
		if err := db.Create(&a).Error; err != nil {
			t.Fatal(err)
		}
	}
	h := newTestBillingHandler(credit.NewLedger(db), nil, "https://example.com", testStripe())

	for user, want := range map[string]struct {
		balance float64
		expires any
	}{
		"u-me-beta":         {30, float64(live)},
		"u-me-beta-expired": {0, nil},
		"u-me-no-beta":      {0, nil},
	} {
		w := doRequest(t, http.MethodGet, "/billing/me", h.Me, user, ``)
		var body struct {
			Credits map[string]any `json:"credits"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if v, ok := body.Credits["betaExpiresAt"]; !ok || v != want.expires {
			t.Errorf("%s: betaExpiresAt = %v (present=%v), want %v", user, v, ok, want.expires)
		}
		if body.Credits["betaBalance"] != want.balance {
			t.Errorf("%s: betaBalance = %v, want %v", user, body.Credits["betaBalance"], want.balance)
		}
	}
}

func TestMeTrialExpiresAtIsNullWithoutTrial(t *testing.T) {
	db := sqlitextest.Open(t)
	h := newTestBillingHandler(credit.NewLedger(db), nil, "https://example.com", testStripe())
	w := doRequest(t, http.MethodGet, "/billing/me", h.Me, "u-me-no-trial", ``)
	var body struct {
		Credits map[string]any `json:"credits"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if v, ok := body.Credits["trialExpiresAt"]; !ok || v != nil {
		t.Fatalf("trialExpiresAt = %v (present=%v), want null", v, ok)
	}
	if body.Credits["trialBalance"] != float64(0) {
		t.Fatalf("trialBalance = %v, want 0", body.Credits["trialBalance"])
	}
}
