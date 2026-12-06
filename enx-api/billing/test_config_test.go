package billing

import (
	"testing"

	accountadapters "enx-api/account/adapters"
	"enx-api/billing/checkout"
	"enx-api/billing/credit"
	billingstripe "enx-api/billing/stripe"
	"enx-api/config"
	"enx-api/repo"
	"enx-api/utils/sqlitex"

	stripeSDK "github.com/stripe/stripe-go/v86"
	"gorm.io/gorm"
)

func testStripe() config.Stripe {
	stripe := config.Default().Stripe
	stripe.WebhookSecret = "whsec_test"
	return stripe
}

func seedSubscription(t *testing.T, db *gorm.DB, userID, customerID, subscriptionID, status string, periodEnd int64) {
	t.Helper()
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{"INSERT INTO subscriptions (user_id,stripe_customer_id,stripe_subscription_id,status,current_period_end,created_at,updated_at) VALUES (?,?,?,?,?,1,1)", []any{userID, customerID, subscriptionID, status, periodEnd}},
		{"INSERT INTO stripe_customers (user_id,stripe_customer_id,created_at) VALUES (?,?,1)", []any{userID, customerID}},
		{"UPDATE users SET accepted_subscription_id=? WHERE id=?", []any{subscriptionID, userID}},
	} {
		if err := db.Exec(stmt.sql, stmt.args...).Error; err != nil {
			t.Fatal(err)
		}
	}
}

// testUsers is the production user lookups over the test database in
// sqlitex.DB (set by sqlitextest.Open).
func testUsers() *accountadapters.Users { return accountadapters.NewUsers(sqlitex.DB, nil) }

func newTestBillingHandler(ledger *credit.Ledger, sc *stripeSDK.Client, frontend string, stripe config.Stripe) *Handler {
	return NewHandler(sc, frontend, stripe.Price, ledger, repo.BillingSubscriptions{}, checkout.New(repo.PortalSessionOwners{}, billingstripe.NewPortalClient(sc, "", "", nil)), config.Default().Credits.LowBalanceThreshold, testUsers())
}
