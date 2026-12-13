package server

import (
	"net/http"
	"strconv"
	"testing"
	"time"

	"enx-api/utils/sqlitex"
)

// ADR-115 over the production router: a program's own join credits decide
// the grant, so a claim works when the Pro monthly credits are 0 and the
// admin form then has no default to offer.
func TestE2E_BetaClaimGrantsProgramJoinCreditsWithoutProCredits(t *testing.T) {
	cfg := noTrialConfig()
	cfg.Stripe.Credits.SubscriptionPro = 0
	cfg.Account.EmailHMACKey = "e2e-hmac-key"
	base, adminToken, plainToken, db := adminDictEnvServed(t, cfg, e2eServer)
	userID := signedInUserID(t, base, plainToken, nonAdminSub)
	t.Cleanup(func() {
		db.Exec("DELETE FROM credit_transactions WHERE user_id = ?", userID)
		db.Exec("DELETE FROM credit_accounts WHERE user_id = ?", userID)
	})

	code, body := doJSON(t, http.MethodGet, base+"/api/admin/beta/programs", adminToken)
	if v, present := body["default_join_credits"]; code != http.StatusOK || !present || v != nil {
		t.Fatalf("list = %d %v, want default_join_credits null", code, body)
	}

	code, body = doJSONBody(t, http.MethodPost, base+"/api/admin/beta/programs", adminToken, map[string]any{"name": "Spring", "join_credits": 321, "join_credits_expiry": map[string]any{"kind": "never"}, "ends_at": time.Now().Add(30 * 24 * time.Hour).UnixMilli()})
	if code != http.StatusOK {
		t.Fatalf("create program = %d %v", code, body)
	}
	programID := int(body["program"].(map[string]any)["id"].(float64))
	code, body = doJSONBody(t, http.MethodPost, base+"/api/admin/beta/programs/"+strconv.Itoa(programID)+"/links", adminToken, map[string]any{"max_claims": 5})
	if code != http.StatusOK {
		t.Fatalf("create link = %d %v", code, body)
	}
	token := body["link"].(map[string]any)["token"].(string)

	code, body = doJSONBody(t, http.MethodPost, base+"/api/beta/invites/"+token+"/claim", plainToken, nil)
	if code != http.StatusOK || body["creditsGranted"] != float64(321) {
		t.Fatalf("claim = %d %v, want creditsGranted 321", code, body)
	}
	var m sqlitex.BetaMembership
	if err := db.Where("user_id = ?", userID).First(&m).Error; err != nil || m.CreditsGranted != 321 {
		t.Errorf("membership = %+v, %v", m, err)
	}
}
