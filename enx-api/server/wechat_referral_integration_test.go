//go:build integration

package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"enx-api/billing/acceptance"
	"enx-api/billing/checkoutcompleted"
	"enx-api/billing/creditperiod"
	"enx-api/billing/invoice"
	"enx-api/billing/invoicepaid"
	"enx-api/billing/webhookevent"
	"enx-api/config"
	"enx-api/metrics"
	"enx-api/platform/clerktest"
	"enx-api/referral"
	refadapters "enx-api/referral/adapters"
	"enx-api/repo"
	"enx-api/utils/sqlitex/sqlitextest"

	"gorm.io/gorm"
)

func TestWeChatReferralClaimAndPayment(t *testing.T) {
	cfg := config.Default()
	issuer := clerktest.NewES384Issuer(t)
	logtoConfig(cfg, issuer)
	db := sqlitextest.Open(t)
	ts := httptest.NewServer(setupRouterWithStripe(db, cfg, metrics.New(), nil))
	defer ts.Close()
	code := wechatInviteCode(t, ts.URL, issuer)
	for _, name := range []string{"unassociated", "late", "eligible"} {
		t.Run(name, func(t *testing.T) {
			token := signLogtoTrialToken(t, issuer, name, nil)
			status, me := doJSON(t, http.MethodGet, ts.URL+"/api/me", token)
			if status != http.StatusOK {
				t.Fatalf("provisioning: %d %v", status, me)
			}
			id := me["id"].(string)
			verified := signLogtoTrialToken(t, issuer, name, "oUnion-"+name)
			wantBonus, wantTrial := float64(0), float64(0)
			if name == "eligible" {
				token, wantBonus, wantTrial = verified, 100, 200
				deletionSQL(t, db, `CREATE TRIGGER referral_unavailable BEFORE INSERT ON referrals
					BEGIN SELECT RAISE(ABORT, 'referral unavailable'); END`)
				status, claim := doJSONBody(t, http.MethodPost, ts.URL+"/api/referral/claim", token, map[string]string{"code": code})
				if status != http.StatusInternalServerError {
					t.Fatalf("failed referral write: %d %v", status, claim)
				}
				deletionSQL(t, db, "DROP TRIGGER referral_unavailable")
				status, billing := doJSON(t, http.MethodGet, ts.URL+"/api/billing/me", token)
				if status != http.StatusOK || billing["credits"].(map[string]any)["trialBalance"] != float64(0) {
					t.Fatalf("failed claim must roll back credits: %d %v", status, billing)
				}
			}
			if name == "late" {
				deletionSQL(t, db, `CREATE TRIGGER association_unavailable BEFORE UPDATE OF wechat_trial_identity_hmac ON users
					BEGIN SELECT RAISE(ABORT, 'association unavailable'); END`)
				token = verified
			}
			assertWeChatClaim(t, ts.URL, token, code, wantBonus)
			if name == "late" {
				deletionSQL(t, db, "DROP TRIGGER association_unavailable")
				if status, me := doJSON(t, http.MethodGet, ts.URL+"/api/me", token); status != http.StatusOK {
					t.Fatalf("retry association: %d %v", status, me)
				}
				deletionCount(t, db, "SELECT count(*) FROM users WHERE auth_subject = 'late' AND wechat_trial_identity_hmac IS NOT NULL", 1)
			}
			effects, pool := wechatPaymentFixture(name, id)
			applier := repo.WebhookEffects{Referral: newReferralPolicy(cfg)}
			if err := db.Transaction(func(tx *gorm.DB) error {
				return applier.Apply(tx, webhookevent.Scope{AccountID: "acct_test", EventID: "evt_" + name}, effects)
			}); err != nil {
				t.Fatal(err)
			}
			wantStatus, wantReward := referral.StatusNoReward, int64(0)
			if name == "eligible" {
				wantStatus, wantReward = referral.StatusPending, 100
			}
			row, found, err := (refadapters.Referrals{}).Get(context.Background(), id)
			if err != nil || !found || row.Code != code || row.RewardsBlocked != (wantBonus == 0) || row.Status != wantStatus || row.RewardAmount != wantReward {
				t.Fatalf("referral after payment: %+v, found %v, err %v", row, found, err)
			}
			status, billing := doJSON(t, http.MethodGet, ts.URL+"/api/billing/me", token)
			if status != http.StatusOK || billing["credits"].(map[string]any)[pool] != float64(500) ||
				billing["credits"].(map[string]any)["trialBalance"] != wantTrial {
				t.Fatalf("billing: %d %v, want purchased 500 and trial %v", status, billing, wantTrial)
			}
		})
	}
}

func wechatInviteCode(t *testing.T, base string, issuer *clerktest.ES384Issuer) string {
	t.Helper()
	referrer := signLogtoTrialToken(t, issuer, "referrer", "oUnion-Referrer")
	status, invite := doJSON(t, http.MethodGet, base+"/api/referral/me", referrer)
	if status != http.StatusOK || invite["code"] == "" {
		t.Fatalf("invite code: %d %v", status, invite)
	}
	return invite["code"].(string)
}

func assertWeChatClaim(t *testing.T, base, token, code string, want float64) {
	t.Helper()
	status, claim := doJSONBody(t, http.MethodPost, base+"/api/referral/claim", token, map[string]string{"code": code})
	if status != http.StatusOK || claim["bonus"] != want {
		t.Fatalf("claim: %d %v, want bonus %v", status, claim, want)
	}
}

func wechatPaymentFixture(name, userID string) (webhookevent.Effects, string) {
	p := referral.FirstPayment{Kind: referral.KindTopup, PaymentIntentID: "pi_" + name, Credits: 500}
	if name == "late" {
		p.Kind, p.InvoiceID = referral.KindSubscription, "in_late"
		now := time.Now()
		return invoicepaid.Effects{
			Observed:       invoicepaid.Observed{SubscriptionID: "sub_late", OwnerUserID: userID},
			Attribution:    &invoicepaid.Attribution{UserID: userID},
			Classification: &invoicepaid.Classification{To: acceptance.Accepted},
			Grant: &invoicepaid.Grant{Kind: invoicepaid.NormalGrant, InvoiceID: p.InvoiceID, PaymentIntentID: p.PaymentIntentID,
				Tier: "pro", Purchased: 500, Applied: 500, Source: creditperiod.Source{SubscriptionID: "sub_late",
					Period: invoice.Period{Start: now.Unix(), End: now.AddDate(0, 1, 0).Unix()}}},
			FirstPayment: &p,
		}, "subscriptionBalance"
	}
	return checkoutcompleted.Effects{
		Observed: checkoutcompleted.Observed{UserID: userID},
		TopUp: &checkoutcompleted.TopUp{CheckoutSessionID: "cs_" + name, UserID: userID, Tier: "small",
			Credits: 500, PaymentIntentID: p.PaymentIntentID},
		FirstPayment: &p,
	}, "topupBalance"
}
