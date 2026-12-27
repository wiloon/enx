//go:build integration

package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/billing"
	"enx-api/billing/credit"
	"enx-api/config"
	"enx-api/repo"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func newSubscribedExpiryRig(t *testing.T, liveStatus string) (*rig, int64) {
	t.Helper()
	r := newRig(t, "subscribed.sql")
	future := time.Now().Add(48 * time.Hour).Unix()
	for _, stmt := range []string{
		"UPDATE subscriptions SET plan='pro' WHERE stripe_subscription_id='sub_subscribed'",
		"UPDATE credit_transactions SET grant_kind='normal_period',stripe_subscription_id='sub_subscribed',stripe_invoice_id='in_subscribed',period_start=1790000000,period_end=1800000000,purchased=500,applied=500 WHERE id='tx_subscribed_grant'",
	} {
		if err := r.db.Exec(stmt).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := r.db.Exec(
		"UPDATE credit_accounts SET subscription_balance=320,topup_balance=42,trial_balance=80,trial_expires_at=?,beta_balance=60,beta_expires_at=? WHERE user_id='u_subscribed'",
		future, future,
	).Error; err != nil {
		t.Fatal(err)
	}
	r.stripe.subscriptionReply = func(id string) string {
		return `{"id":"` + id + `","object":"subscription","customer":"cus_subscribed","status":"` + liveStatus + `","items":{"object":"list","has_more":false,"data":[{"id":"si_subscribed","current_period_end":1800000000,"price":{"id":"price_pro_m"}}]}}`
	}
	var initRev int64
	if err := r.db.Raw("SELECT billing_version FROM users WHERE id='u_subscribed'").Scan(&initRev).Error; err != nil {
		t.Fatal(err)
	}
	return r, initRev
}

func deliverAndProcess(t *testing.T, r *rig, eventID, eventType, object string) {
	t.Helper()
	if code := r.deliver(t, eventID, eventType, object); code != http.StatusOK {
		t.Fatalf("deliver %s = %d, want 200", eventID, code)
	}
	r.tickers.tick(testPoll)
	eventually(t, eventID+" processed", func() bool { status, _ := eventStatus(t, eventID); return status == "processed" })
}

func queryInt64(t *testing.T, db *gorm.DB, sql string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := db.Raw(sql, args...).Scan(&n).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

func queryString(t *testing.T, db *gorm.DB, sql string, args ...any) string {
	t.Helper()
	var s string
	if err := db.Raw(sql, args...).Scan(&s).Error; err != nil {
		t.Fatal(err)
	}
	return s
}

func billingMeResponse(t *testing.T, db *gorm.DB, userID string) map[string]any {
	t.Helper()
	h := billing.NewHandler(nil, "", config.StripePrice{}, credit.NewLedger(db), repo.BillingSubscriptions{}, nil, 0, nil)
	engine := gin.New()
	engine.GET("/api/billing/me", func(c *gin.Context) {
		c.Set("user_id", userID)
		h.Me(c)
	})
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/billing/me", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/billing/me = %d: %s", rec.Code, rec.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body
}

func TestMountedSubscriptionDeletedExpiresPoolAndSurvivesReplaysAndRefund(t *testing.T) {
	r, initRev := newSubscribedExpiryRig(t, "canceled")
	r.start(t)
	eventually(t, "endpoint discovery", func() bool { return r.a.identity.Endpoint().AccountID != "" })

	canceledObj := `{"id":"sub_subscribed","object":"subscription","customer":"cus_subscribed","status":"canceled"}`
	deliverAndProcess(t, r, "evt_sub_deleted", "customer.subscription.deleted", canceledObj)

	if status := queryString(t, r.db, "SELECT status FROM subscriptions WHERE stripe_subscription_id='sub_subscribed'"); status != "canceled" {
		t.Fatalf("status = %q, want canceled", status)
	}
	if rev := queryInt64(t, r.db, "SELECT billing_version FROM users WHERE id='u_subscribed'"); rev != initRev+1 {
		t.Fatalf("billing_version = %d, want single increment %d", rev, initRev+1)
	}
	var expireRows []struct {
		Amount       int64
		BalanceAfter int64
		Feature      string
		Note         string
	}
	if err := r.db.Raw("SELECT amount, balance_after, feature, note FROM credit_transactions WHERE user_id='u_subscribed' AND type='EXPIRE'").Scan(&expireRows).Error; err != nil {
		t.Fatal(err)
	}
	if len(expireRows) != 1 || expireRows[0].Amount != -320 || expireRows[0].BalanceAfter != 0 ||
		expireRows[0].Feature != "subscription" || !strings.Contains(expireRows[0].Note, "sub_subscribed") {
		t.Fatalf("EXPIRE rows = %+v, want one -320 subscription debit noting sub_subscribed", expireRows)
	}

	me := billingMeResponse(t, r.db, "u_subscribed")
	credits := me["credits"].(map[string]any)
	if credits["subscriptionBalance"].(float64) != 0 ||
		credits["topupBalance"].(float64) != 42 ||
		credits["trialBalance"].(float64) != 80 ||
		credits["betaBalance"].(float64) != 60 {
		t.Fatalf("/billing/me credits = %+v, want sub=0 topup=42 trial=80 beta=60", credits)
	}

	// Replay the end event, deliver a second ended event, and deliver a late
	// event carrying older payload state: pool stays 0 with one EXPIRE row.
	deliverAndProcess(t, r, "evt_sub_deleted", "customer.subscription.deleted", canceledObj)
	deliverAndProcess(t, r, "evt_sub_updated_ended", "customer.subscription.updated", canceledObj)
	deliverAndProcess(t, r, "evt_sub_late_active", "customer.subscription.updated",
		`{"id":"sub_subscribed","object":"subscription","customer":"cus_subscribed","status":"active"}`)

	if n := queryInt64(t, r.db, "SELECT count(*) FROM credit_transactions WHERE type='EXPIRE'"); n != 1 {
		t.Fatalf("EXPIRE rows after replays/late events = %d, want 1", n)
	}
	if bal := queryInt64(t, r.db, "SELECT subscription_balance FROM credit_accounts WHERE user_id='u_subscribed'"); bal != 0 {
		t.Fatalf("subscription_balance = %d, want 0", bal)
	}

	// Refund of the ended subscription's last invoice after expiry deducts no
	// additional subscription credits and leaves the pool at 0.
	refundObj := `{"id":"ch_subscription","object":"charge","payment_intent":"pi_subscribed","amount_refunded":5000,"amount_captured":5000}`
	deliverAndProcess(t, r, "evt_refund_after_expiry", "charge.refunded", refundObj)

	if bal := queryInt64(t, r.db, "SELECT subscription_balance FROM credit_accounts WHERE user_id='u_subscribed'"); bal != 0 {
		t.Fatalf("subscription_balance after refund = %d, want 0", bal)
	}
	if topup := queryInt64(t, r.db, "SELECT topup_balance FROM credit_accounts WHERE user_id='u_subscribed'"); topup != 42 {
		t.Fatalf("topup_balance after refund = %d, want unchanged 42", topup)
	}
	var clawbacks []int64
	if err := r.db.Raw("SELECT amount FROM credit_transactions WHERE type='CLAWBACK'").Scan(&clawbacks).Error; err != nil {
		t.Fatal(err)
	}
	if len(clawbacks) != 1 || clawbacks[0] != 0 {
		t.Fatalf("clawback amounts = %v, want [0]", clawbacks)
	}
	if cancels := r.stripe.subscriptionCancels.Load(); cancels != 0 {
		t.Fatalf("Stripe cancellations = %d, want 0 for already-ended subscription", cancels)
	}
}

func TestMountedSubscriptionDeletedSkipsExpiryDuringAndAfterAccountDeletion(t *testing.T) {
	cases := []struct {
		name         string
		eventID      string
		setupSQL     []string
		wantAccounts int64
		wantSubBal   int64
	}{
		{
			name:         "deletion in progress",
			eventID:      "evt_del_in_progress",
			setupSQL:     []string{"INSERT INTO account_deletion_gates (user_id, state, started_at, updated_at) VALUES ('u_subscribed', 'in_progress', 1, 1)"},
			wantAccounts: 1,
			wantSubBal:   320,
		},
		{
			name:    "deleted or missing owner without credit account",
			eventID: "evt_del_missing_owner",
			setupSQL: []string{
				"DELETE FROM credit_accounts WHERE user_id='u_subscribed'",
				"DELETE FROM users WHERE id='u_subscribed'",
			},
			wantAccounts: 0,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r, _ := newSubscribedExpiryRig(t, "canceled")
			for _, stmt := range tc.setupSQL {
				if err := r.db.Exec(stmt).Error; err != nil {
					t.Fatal(err)
				}
			}
			r.start(t)
			eventually(t, "endpoint discovery", func() bool { return r.a.identity.Endpoint().AccountID != "" })

			deliverAndProcess(t, r, tc.eventID, "customer.subscription.deleted",
				`{"id":"sub_subscribed","object":"subscription","customer":"cus_subscribed","status":"canceled"}`)

			if status := queryString(t, r.db, "SELECT status FROM subscriptions WHERE stripe_subscription_id='sub_subscribed'"); status != "canceled" {
				t.Fatalf("status = %q, want canceled", status)
			}
			if n := queryInt64(t, r.db, "SELECT count(*) FROM credit_transactions WHERE type='EXPIRE'"); n != 0 {
				t.Fatalf("EXPIRE rows = %d, want 0", n)
			}
			if n := queryInt64(t, r.db, "SELECT count(*) FROM credit_accounts WHERE user_id='u_subscribed'"); n != tc.wantAccounts {
				t.Fatalf("credit_accounts rows = %d, want %d", n, tc.wantAccounts)
			}
			if tc.wantAccounts > 0 {
				if bal := queryInt64(t, r.db, "SELECT subscription_balance FROM credit_accounts WHERE user_id='u_subscribed'"); bal != tc.wantSubBal {
					t.Fatalf("subscription_balance = %d, want unchanged %d", bal, tc.wantSubBal)
				}
			}
		})
	}
}

func TestMountedSubscriptionExpiryRetriesOnStaleVersionAndOwnerRevision(t *testing.T) {
	cases := []struct {
		name           string
		eventID        string
		concurrentSQL  string
		wantExpireRows int64
		wantSubBal     int64
	}{
		{
			name:           "stale subscription version rolls back and retries",
			eventID:        "evt_stale_version",
			concurrentSQL:  "UPDATE subscriptions SET version = version + 1 WHERE stripe_subscription_id = 'sub_subscribed'",
			wantExpireRows: 1,
			wantSubBal:     0,
		},
		{
			name:           "stale owner revision rolls back and retry rechecks ownership",
			eventID:        "evt_stale_revision",
			concurrentSQL:  "UPDATE users SET billing_version = billing_version + 1, accepted_subscription_id = 'sub_replacement' WHERE id = 'u_subscribed'",
			wantExpireRows: 0,
			wantSubBal:     320,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r, _ := newSubscribedExpiryRig(t, "canceled")
			baseReply := r.stripe.subscriptionReply
			var calls atomic.Int64
			r.stripe.subscriptionReply = func(id string) string {
				if calls.Add(1) == 1 {
					if err := r.db.Exec(tc.concurrentSQL).Error; err != nil {
						t.Errorf("concurrent update: %v", err)
					}
				}
				return baseReply(id)
			}
			r.start(t)
			eventually(t, "endpoint discovery", func() bool { return r.a.identity.Endpoint().AccountID != "" })

			if code := r.deliver(t, tc.eventID, "customer.subscription.deleted",
				`{"id":"sub_subscribed","object":"subscription","customer":"cus_subscribed","status":"canceled"}`); code != http.StatusOK {
				t.Fatalf("deliver = %d", code)
			}
			r.tickers.tick(testPoll)
			eventually(t, "first attempt retried", func() bool {
				status, attempts := eventStatus(t, tc.eventID)
				return status == "pending" && attempts == 1
			})

			// Stale first attempt must commit neither snapshot nor credit write.
			if status := queryString(t, r.db, "SELECT status FROM subscriptions WHERE stripe_subscription_id='sub_subscribed'"); status != "active" {
				t.Fatalf("status after stale attempt = %q, want active", status)
			}
			if n := queryInt64(t, r.db, "SELECT count(*) FROM credit_transactions WHERE type='EXPIRE'"); n != 0 {
				t.Fatalf("EXPIRE rows after stale attempt = %d, want 0", n)
			}
			if bal := queryInt64(t, r.db, "SELECT subscription_balance FROM credit_accounts WHERE user_id='u_subscribed'"); bal != 320 {
				t.Fatalf("subscription_balance after stale attempt = %d, want 320", bal)
			}

			if err := r.db.Exec("UPDATE stripe_webhook_events SET next_attempt_at = 0 WHERE event_id = ?", tc.eventID).Error; err != nil {
				t.Fatal(err)
			}
			r.tickers.tick(testPoll)
			eventually(t, "retry processed", func() bool { status, _ := eventStatus(t, tc.eventID); return status == "processed" })

			if status := queryString(t, r.db, "SELECT status FROM subscriptions WHERE stripe_subscription_id='sub_subscribed'"); status != "canceled" {
				t.Fatalf("status after retry = %q, want canceled", status)
			}
			if n := queryInt64(t, r.db, "SELECT count(*) FROM credit_transactions WHERE type='EXPIRE'"); n != tc.wantExpireRows {
				t.Fatalf("EXPIRE rows after retry = %d, want %d", n, tc.wantExpireRows)
			}
			if bal := queryInt64(t, r.db, "SELECT subscription_balance FROM credit_accounts WHERE user_id='u_subscribed'"); bal != tc.wantSubBal {
				t.Fatalf("subscription_balance after retry = %d, want %d", bal, tc.wantSubBal)
			}
		})
	}
}
