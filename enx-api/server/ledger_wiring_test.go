package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"enx-api/billing/credit"
	"enx-api/config"
	"enx-api/metrics"
	"enx-api/referral"
	"enx-api/referral/adapters"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	stripeSDK "github.com/stripe/stripe-go/v86"
)

// These tests drive the credit ledger through the production wiring, for the
// callers no other router test covers.

// Each AI text route settles its own feature's price. The handler answers 200
// even when settling fails, so the assertion is the persisted charge.
func TestE2E_AITextRoutesChargeTheLedger(t *testing.T) {
	// The fake model reports 150 prompt and 40 completion tokens, so with
	// weights 1 and 3 a call costs ceil(270 / divisor).
	for _, c := range []struct {
		name, path, reply, feature string
		body                       map[string]string
		cost                       int64
	}{
		{
			name: "sentence", path: "/api/translate/sentence", reply: "你好，世界。", feature: "translate_sentence",
			body: map[string]string{"sentence": "Hello world."}, cost: 3,
		},
		{
			name: "rephrase", path: "/api/rephrase", feature: "rephrase_to_english",
			reply: `{"idiomatic": "Could you take a look?", "alternatives": [{"text": "Mind checking this?", "register": "casual"}]}`,
			body:  map[string]string{"input": "帮我看下这个"}, cost: 5,
		},
	} {
		t.Run(c.name, func(t *testing.T) {
			model := fakeDeepSeek(t, c.reply)
			cfg := noTrialConfig()
			cfg.Stripe.Costs.Translate = config.TokenPrice{WeightIn: 1, WeightOut: 3, Divisor: 100}
			cfg.Stripe.Costs.Rephrase = config.TokenPrice{WeightIn: 1, WeightOut: 3, Divisor: 54}
			cfg.SentenceTranslate.Provider = "deepseek"
			cfg.SentenceTranslate.DeepSeek = config.OpenAICompatible{APIKey: "test-key", BaseURL: model.URL}
			base, _, token := adminDictEnvWithConfig(t, cfg)
			userID := signedInUserID(t, base, token, nonAdminSub)
			if err := sqlitex.DB.Create(&sqlitex.CreditAccount{UserId: userID, TopupBalance: 25, UpdatedAt: 1}).Error; err != nil {
				t.Fatal(err)
			}

			code, body := doJSONBody(t, http.MethodPost, base+c.path, token, c.body)
			if code != http.StatusOK {
				t.Fatalf("POST %s: code=%d body=%+v", c.path, code, body)
			}

			var charges []sqlitex.CreditTransaction
			if err := sqlitex.DB.Where("user_id = ? AND type = ?", userID, credit.TypeSettle).Find(&charges).Error; err != nil {
				t.Fatal(err)
			}
			if len(charges) != 1 || charges[0].Feature != c.feature || charges[0].Amount != -c.cost {
				t.Fatalf("charges = %+v, want one of %d for %s", charges, -c.cost, c.feature)
			}
			var account sqlitex.CreditAccount
			if err := sqlitex.DB.Where("user_id = ?", userID).First(&account).Error; err != nil || account.TopupBalance != 25-c.cost {
				t.Fatalf("topup balance = %d, %v; want %d", account.TopupBalance, err, 25-c.cost)
			}
		})
	}
}

func TestE2E_ReferralClaimGrantsTheInviteeBonus(t *testing.T) {
	cfg := noTrialConfig()
	cfg.Credits.Referral.InviteeBonus = 70
	cfg.Account.EmailHMACKey = "e2e-hmac-key"
	base, referrer, invitee := adminDictEnvWithConfig(t, cfg)
	inviteeID := signedInUserID(t, base, invitee, nonAdminSub)
	code, body := doJSON(t, http.MethodGet, base+"/api/referral/me", referrer)
	invite, _ := body["code"].(string)
	if code != http.StatusOK || invite == "" {
		t.Fatalf("referral/me: code=%d body=%+v", code, body)
	}

	code, body = doJSONBody(t, http.MethodPost, base+"/api/referral/claim", invitee, map[string]string{"code": invite})
	if code != http.StatusOK || body["bonus"] != float64(70) {
		t.Fatalf("referral/claim: code=%d body=%+v, want a bonus of 70", code, body)
	}

	var account sqlitex.CreditAccount
	if err := sqlitex.DB.Where("user_id = ?", inviteeID).First(&account).Error; err != nil || account.TrialBalance != 70 {
		t.Fatalf("invitee's trial balance = %d, %v; want 70", account.TrialBalance, err)
	}
	var rows int64
	if err := sqlitex.DB.Model(&sqlitex.CreditTransaction{}).Where("user_id = ? AND type = ? AND amount = ?", inviteeID, credit.TypeGrantReferralBonus, 70).Count(&rows).Error; err != nil || rows != 1 {
		t.Fatalf("bonus rows = %d, %v; want 1", rows, err)
	}
}

// NewReferralService is what the reward worker is built from: a due reward
// reaches the ledger it is given.
func TestReferralServicePaysADueRewardIntoTheLedger(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := context.Background()
	now := time.Now()
	for _, id := range []string{"alice", "bob"} {
		if err := db.Create(&sqlitex.User{Id: id, AuthSubject: "user_" + id, Name: id, Status: "active", CreatedAt: now.Add(-60 * 24 * time.Hour)}).Error; err != nil {
			t.Fatal(err)
		}
	}
	refs := adapters.Referrals{}
	if _, err := refs.Insert(ctx, referral.Referral{
		InviteeID: "bob", ReferrerID: "alice", Code: "AAAAAAAA", ClaimedAt: now.Add(-30 * 24 * time.Hour), Status: referral.StatusClaimed,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := refs.RecordFirstPayment(ctx, "bob", referral.FirstPayment{
		Kind: referral.KindTopup, PaymentIntentID: "pi_bob", Credits: 300, PaidAt: now.Add(-15 * 24 * time.Hour),
	}, referral.Reward{Status: referral.StatusPending, Amount: 60, DueAt: now.Add(-24 * time.Hour)}); err != nil {
		t.Fatal(err)
	}
	// Stripe reports no refunded or disputed charge for the payment.
	stripe := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"object":"list","url":"/v1/charges","has_more":false,"data":[]}`))
	}))
	t.Cleanup(stripe.Close)
	backend := stripeSDK.GetBackendWithConfig(stripeSDK.APIBackend, &stripeSDK.BackendConfig{
		URL: stripeSDK.String(stripe.URL), HTTPClient: stripe.Client(),
	})
	sc := stripeSDK.NewClient("sk_test_fake", stripeSDK.WithBackends(&stripeSDK.Backends{API: backend}))

	run, err := NewReferralService(config.Default(), credit.NewLedger(db), sc, metrics.New()).PayDueRewards(ctx)
	if err != nil || run.Rewarded != 1 || len(run.Errors) != 0 {
		t.Fatalf("PayDueRewards = %+v, %v; want one rewarded", run, err)
	}

	var rows int64
	if err := db.Model(&sqlitex.CreditTransaction{}).Where("user_id = ? AND type = ? AND amount = ?", "alice", credit.TypeGrantReferralReward, 60).Count(&rows).Error; err != nil || rows != 1 {
		t.Fatalf("referrer's reward rows = %d, %v; want 1", rows, err)
	}
	paid, ok, err := refs.Get(ctx, "bob")
	if err != nil || !ok || paid.Status != referral.StatusRewarded {
		t.Fatalf("referral = %+v, %v, %v; want it rewarded", paid, ok, err)
	}
}
