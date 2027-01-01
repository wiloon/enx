package server

import (
	"context"
	"net/http"
	"net/url"
	"testing"
	"time"

	"enx-api/billing/credit"
	"enx-api/repo"
	"enx-api/utils/sqlitex"

	"github.com/golang-jwt/jwt/v5"
)

// ADR-049 Decision 11: the users page API sits behind RequireAdmin.
func TestE2E_AdminUsers_RequiresAdmin(t *testing.T) {
	base, _, plainToken := adminDictEnv(t)

	for _, path := range []string{"/api/admin/users", "/api/admin/users/x", "/api/admin/users/x/transactions"} {
		if code, _ := doJSON(t, http.MethodGet, base+path, plainToken); code != http.StatusForbidden {
			t.Errorf("GET %s as non-admin: status = %d, want 403", path, code)
		}
		if code, _ := doJSON(t, http.MethodGet, base+path, ""); code != http.StatusUnauthorized {
			t.Errorf("GET %s unauthenticated: status = %d, want 401", path, code)
		}
	}
}

// Wiring: the three admin users routes read the real store, so a user's
// credit grant, AI spend and lookups show on the list, the detail and the
// ledger. The totals, usage window, sorts and status mapping are covered in
// the service and store tests.
func TestE2E_AdminUsers_ListDetailAndLedger(t *testing.T) {
	base, adminToken, plainToken, db := adminDictEnvServed(t, noTrialConfig(), e2eServer)
	ledger := credit.NewLedger(db)
	userID := signedInUserID(t, base, plainToken, nonAdminSub)
	ctx := context.Background()
	if err := ledger.GrantAdmin(ctx, userID, 70, "support comp"); err != nil {
		t.Fatalf("GrantAdmin: %v", err)
	}
	if err := ledger.Settle(ctx, userID, "translate_sentence", 40); err != nil {
		t.Fatalf("Settle: %v", err)
	}
	if err := repo.AddLookupEvent(ctx, sqlitex.LookupEvent{UserID: userID, At: time.Now().UnixMilli(), Outcome: "allowed"}); err != nil {
		t.Fatalf("AddLookupEvent: %v", err)
	}

	code, body := doJSON(t, http.MethodGet, base+"/api/admin/users?q=plain@", adminToken)
	users, _ := body["users"].([]any)
	if code != http.StatusOK || len(users) != 1 {
		t.Fatalf("list: status %d body %v, want the plain user", code, body)
	}
	row := users[0].(map[string]any)
	if row["id"] != userID || row["balances"].(map[string]any)["total"] != float64(30) || row["totals"].(map[string]any)["consumed"] != float64(40) {
		t.Fatalf("list row = %v, want a total of 30 after 70 granted and 40 consumed", row)
	}

	code, body = doJSON(t, http.MethodGet, base+"/api/admin/users/"+userID, adminToken)
	days, _ := body["dailyLookups"].([]any)
	spend, _ := body["aiSpend"].([]any)
	if code != http.StatusOK || len(days) != 30 || days[29].(map[string]any)["count"] != float64(1) ||
		len(spend) != 1 || spend[0].(map[string]any)["credits"] != float64(40) {
		t.Fatalf("detail: status %d body %v, want today's lookup and 40 credits of AI spend", code, body)
	}

	code, body = doJSON(t, http.MethodGet, base+"/api/admin/users/"+userID+"/transactions", adminToken)
	rows, _ := body["transactions"].([]any)
	if code != http.StatusOK || len(rows) != 2 || rows[0].(map[string]any)["source"] != "ai" || rows[1].(map[string]any)["source"] != "admin" {
		t.Fatalf("ledger: status %d body %v, want the settle then the grant with their sources", code, body)
	}
}

func TestE2E_AdminUsers_LoginUserID(t *testing.T) {
	t.Run("Clerk", func(t *testing.T) {
		base, adminToken, userToken := adminDictEnv(t)
		assertAdminUserIdentity(t, base, adminToken, userToken, nonAdminSub, "plain@example.com", "plain")
	})
	t.Run("Logto", func(t *testing.T) {
		ts, issuer, _ := newLogtoTestServer(t, "nickname")
		const subject = "logto-subject"
		adminToken := signLogtoToken(t, issuer, adminSub, jwt.MapClaims{"wechat_unionid": "admin-union"})
		userToken := signLogtoToken(t, issuer, subject, jwt.MapClaims{"email": "", "nickname": "Pat", "wechat_unionid": "logto-subject"})
		assertAdminUserIdentity(t, ts.URL, adminToken, userToken, subject, "", "Pat")
	})
}

func assertAdminUserIdentity(t *testing.T, base, adminToken, userToken, subject, email, name string) {
	t.Helper()
	userID := signedInUserID(t, base, userToken, subject)
	if userID == subject {
		t.Fatal("test account ID must differ from the login subject")
	}

	path := base + "/api/admin/users"
	for _, tc := range []struct {
		label, query string
		want         int
	}{
		{"account ID", userID, 1},
		{"exact login subject", subject, 1},
		{"partial login subject", subject[:len(subject)-1], 0},
	} {
		t.Run(tc.label, func(t *testing.T) {
			code, body := doJSON(t, http.MethodGet, path+"?q="+url.QueryEscape(tc.query), adminToken)
			rows, ok := body["users"].([]any)
			if code != http.StatusOK || !ok || len(rows) != tc.want || body["total"] != float64(tc.want) {
				t.Fatalf("list: %d %v, want %d rows and matching total", code, body, tc.want)
			}
			if tc.want == 1 {
				row := rows[0].(map[string]any)
				if row["id"] != userID || row["loginUserId"] != subject || row["email"] != email || row["name"] != name {
					t.Errorf("list row = %v, want account %q, login subject %q, email %q, name %q", row, userID, subject, email, name)
				}
				if _, ok := row["registrationMethod"]; ok {
					t.Errorf("compatibility list row includes registrationMethod: %v", row)
				}
			}
		})
	}

	code, body := doJSON(t, http.MethodGet, path+"/"+url.PathEscape(userID), adminToken)
	user, _ := body["user"].(map[string]any)
	if code != http.StatusOK || user["id"] != userID || user["email"] != email || user["name"] != name {
		t.Fatalf("detail: %d %v, want the same account and profile", code, body)
	}
	if _, ok := user["loginUserId"]; ok {
		t.Errorf("detail user includes loginUserId: %v", user)
	}
	code, me := doJSON(t, http.MethodGet, base+"/api/me", userToken)
	if code != http.StatusOK {
		t.Fatalf("GET /api/me = %d %v", code, me)
	}
	assertRegistrationMethodOmitted(t, me, user)
}

// assertRegistrationMethodOmitted checks the session and admin detail payloads.
// Callers keep their own identity, list and authorization checks.
func assertRegistrationMethodOmitted(t *testing.T, me, detailUser map[string]any) {
	t.Helper()
	if _, ok := me["registrationMethod"]; ok {
		t.Errorf("GET /api/me includes registrationMethod: %v", me)
	}
	if _, ok := detailUser["registrationMethod"]; ok {
		t.Errorf("detail user includes registrationMethod: %v", detailUser)
	}
}
