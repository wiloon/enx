package server

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"enx-api/utils/sqlitex"
)

// ADR-102 over the production routes: /api/me lists only the active beta
// programs, and the admin user detail lists every membership.
func TestE2E_BetaMembershipsOnMeAndAdminDetail(t *testing.T) {
	base, adminToken, plainToken, db := adminDictEnvServed(t, noTrialConfig(), e2eServer)
	userID := signedInUserID(t, base, plainToken, nonAdminSub)

	if code, body := doJSON(t, http.MethodGet, base+"/api/me", plainToken); code != http.StatusOK || string(mustJSON(t, body["betaPrograms"])) != `[]` {
		t.Fatalf("me before any beta: status %d betaPrograms %v, want []", code, body["betaPrograms"])
	}

	now := time.Now().UnixMilli()
	alpha, spring := sqlitex.BetaProgram{Name: "Alpha", CreatedAt: now}, sqlitex.BetaProgram{Name: "Spring", CreatedAt: now}
	for _, p := range []*sqlitex.BetaProgram{&alpha, &spring} {
		if err := db.Create(p).Error; err != nil {
			t.Fatal(err)
		}
	}
	ended, reason := now+1000, "removed"
	for _, m := range []sqlitex.BetaMembership{
		{ProgramId: alpha.Id, UserId: userID, InviteLinkId: 1, CreditsGranted: 300, StartedAt: now, EndedAt: &ended, EndReason: &reason},
		{ProgramId: spring.Id, UserId: userID, InviteLinkId: 2, CreditsGranted: 500, StartedAt: now + 1},
	} {
		if err := db.Create(&m).Error; err != nil {
			t.Fatal(err)
		}
	}

	if code, body := doJSON(t, http.MethodGet, base+"/api/me", plainToken); code != http.StatusOK || string(mustJSON(t, body["betaPrograms"])) != `["Spring"]` {
		t.Fatalf("me: status %d betaPrograms %v, want only the active [Spring]", code, body["betaPrograms"])
	}

	code, body := doJSON(t, http.MethodGet, base+"/api/admin/users/"+userID, adminToken)
	rows, _ := body["betaMemberships"].([]any)
	if code != http.StatusOK || len(rows) != 2 {
		t.Fatalf("detail: status %d betaMemberships %v, want both memberships", code, body["betaMemberships"])
	}
	spr, alp := rows[0].(map[string]any), rows[1].(map[string]any)
	if spr["program"] != "Spring" || spr["endedAt"] != nil || spr["creditsGranted"] != float64(500) ||
		alp["program"] != "Alpha" || alp["endReason"] != "removed" || alp["endedAt"] == nil || alp["creditsGranted"] != float64(300) {
		t.Fatalf("betaMemberships = %v", rows)
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
