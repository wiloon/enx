package billing

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"enx-api/billing/credit"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"
)

// The checkout handlers answer 401 for a signed-in id with no user row and
// for a failed lookup alike, and make no Stripe call.
func TestCheckoutAnswers401WhenTheUserCannotBeLookedUp(t *testing.T) {
	for _, tc := range []struct {
		name   string
		break_ bool
	}{{"missing row", false}, {"database error", true}} {
		t.Run(tc.name, func(t *testing.T) {
			db := sqlitextest.Open(t)
			if tc.break_ {
				if err := db.Exec("DROP TABLE users").Error; err != nil {
					t.Fatal(err)
				}
			}
			h := newTestBillingHandler(credit.NewLedger(db), fakeStripeClient(t, db, func(url.Values) { t.Error("Stripe was called") }), "https://example.com", testStripe())
			for _, c := range []struct {
				path string
				fn   func() int
			}{
				{"/billing/checkout/topup", func() int {
					return doRequest(t, http.MethodPost, "/billing/checkout/topup", h.CheckoutTopup, "ghost", `{"tier":"small"}`).Code
				}},
				{"/billing/checkout/subscription", func() int {
					return doRequest(t, http.MethodPost, "/billing/checkout/subscription", h.CheckoutSubscription, "ghost", `{"plan":"pro"}`).Code
				}},
			} {
				if got := c.fn(); got != http.StatusUnauthorized {
					t.Errorf("%s: status %d, want 401", c.path, got)
				}
			}
		})
	}
}

// By email, the admin finds nobody (404), the one match, or fails on an
// email query error (500); by id a failed lookup is the same 404 as no row.
func TestAdminCredits_LookupOutcomes(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := credit.NewLedger(db)
	u := seedGrantee(t, db, "lookup-one", "one@example.com")

	w := adminRequest(t, ledger, grantPath, `{"email":"one@example.com","amount":5,"reason":"r"}`)
	var body struct {
		UserID string `json:"userId"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusOK || body.UserID != u.Id {
		t.Fatalf("one match: status %d body %s, want 200 for %s", w.Code, w.Body.String(), u.Id)
	}
	if w := adminRequest(t, ledger, grantPath, `{"email":"none@example.com","amount":5,"reason":"r"}`); w.Code != http.StatusNotFound {
		t.Fatalf("no match: status %d, want 404", w.Code)
	}

	if err := sqlitex.DB.Exec("DROP TABLE users").Error; err != nil {
		t.Fatal(err)
	}
	w = adminRequest(t, ledger, grantPath, `{"email":"one@example.com","amount":5,"reason":"r"}`)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("email query error: status %d, want 500", w.Code)
	}
	w = adminRequest(t, ledger, grantPath, `{"userId":"lookup-one","amount":5,"reason":"r"}`)
	if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), "no user with that id") {
		t.Fatalf("id lookup error: status %d body %s, want 404 no user with that id", w.Code, w.Body.String())
	}
}

// Candidates of an ambiguous email come in created_at, id order.
func TestAdminCredits_AmbiguousCandidatesAreOrderedByCreationThenID(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := credit.NewLedger(db)
	for _, id := range []string{"amb-c", "amb-a", "amb-b"} {
		seedGrantee(t, db, id, "dup@example.com")
	}
	if err := db.Exec("UPDATE users SET created_at = '2026-01-01 00:00:00' WHERE id IN ('amb-a','amb-b')").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("UPDATE users SET created_at = '2026-02-01 00:00:00' WHERE id = 'amb-c'").Error; err != nil {
		t.Fatal(err)
	}

	w := adminRequest(t, ledger, grantPath, `{"email":"dup@example.com","amount":5,"reason":"r"}`)

	var body struct {
		Candidates []struct {
			UserID string `json:"userId"`
		} `json:"candidates"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusConflict {
		t.Fatalf("status %d body %s, want 409", w.Code, w.Body.String())
	}
	var got []string
	for _, c := range body.Candidates {
		got = append(got, c.UserID)
	}
	if strings.Join(got, ",") != "amb-a,amb-b,amb-c" {
		t.Fatalf("candidates %v, want amb-a, amb-b, amb-c", got)
	}
}
