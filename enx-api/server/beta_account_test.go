package server

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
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
		createMembership(t, db, m)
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

// A program past its ends_at counts as ended before any sweep stored it: its
// membership still has a NULL ended_at, yet /api/me omits the program.
func TestE2E_BetaBadgeOmitsAnOverduePrograms(t *testing.T) {
	base, _, plainToken, db := adminDictEnvServed(t, noTrialConfig(), e2eServer)
	userID := signedInUserID(t, base, plainToken, nonAdminSub)

	now := time.Now().UnixMilli()
	past, future := now-1000, now+int64(time.Hour/time.Millisecond)
	overdue := sqlitex.BetaProgram{Name: "Overdue", CreatedAt: now - 5000, EndsAt: &past}
	running := sqlitex.BetaProgram{Name: "Running", CreatedAt: now - 5000, EndsAt: &future}
	for _, p := range []*sqlitex.BetaProgram{&overdue, &running} {
		if err := db.Create(p).Error; err != nil {
			t.Fatal(err)
		}
	}
	for i, p := range []sqlitex.BetaProgram{overdue, running} {
		createMembership(t, db, sqlitex.BetaMembership{ProgramId: p.Id, UserId: userID, InviteLinkId: int64(i + 1), CreditsGranted: 100, StartedAt: now - 4000})
	}

	if code, body := doJSON(t, http.MethodGet, base+"/api/me", plainToken); code != http.StatusOK || string(mustJSON(t, body["betaPrograms"])) != `["Running"]` {
		t.Fatalf("me: status %d betaPrograms %v, want [Running] without the overdue program", code, body["betaPrograms"])
	}
}

// ADR-123 Decision 7: /api/me carries the user's own beta history, newest
// first, with the effective end of an overdue-but-unswept membership; the
// admin user detail keeps its shape.
func TestE2E_MeCarriesBetaMembershipHistory(t *testing.T) {
	base, adminToken, plainToken, db := adminDictEnvServed(t, noTrialConfig(), e2eServer)
	userID := signedInUserID(t, base, plainToken, nonAdminSub)

	if code, body := doJSON(t, http.MethodGet, base+"/api/me", plainToken); code != http.StatusOK || string(mustJSON(t, body["betaMemberships"])) != `[]` {
		t.Fatalf("me before any beta: status %d betaMemberships %v, want []", code, body["betaMemberships"])
	}

	now := time.Now().Truncate(time.Second).UnixMilli()
	hour := int64(time.Hour / time.Millisecond)
	scheduledEnd, overdueEnd := now+hour, now-hour
	programs := []*sqlitex.BetaProgram{
		{Name: "Scheduled", CreatedAt: now - 9*hour, EndsAt: &scheduledEnd},
		{Name: "Legacy", CreatedAt: now - 9*hour},
		{Name: "Removed", CreatedAt: now - 9*hour},
		{Name: "Overdue", CreatedAt: now - 9*hour, EndsAt: &overdueEnd},
		{Name: "Others", CreatedAt: now - 9*hour},
	}
	for _, p := range programs {
		if err := db.Create(p).Error; err != nil {
			t.Fatal(err)
		}
	}
	removedAt, reason := now-2*hour, "removed"
	for i, m := range []sqlitex.BetaMembership{
		{ProgramId: programs[0].Id, UserId: userID, StartedAt: now - 1*hour},
		{ProgramId: programs[1].Id, UserId: userID, StartedAt: now - 3*hour},
		{ProgramId: programs[2].Id, UserId: userID, StartedAt: now - 5*hour, EndedAt: &removedAt, EndReason: &reason},
		{ProgramId: programs[3].Id, UserId: userID, StartedAt: now - 7*hour},
		{ProgramId: programs[4].Id, UserId: "someone-else", StartedAt: now - 2*hour},
	} {
		m.InviteLinkId, m.CreditsGranted = int64(i+1), 100
		createMembership(t, db, m)
	}

	code, body := doJSON(t, http.MethodGet, base+"/api/me", plainToken)
	if code != http.StatusOK {
		t.Fatalf("me: status %d", code)
	}
	rfc := func(ms int64) string { return time.UnixMilli(ms).UTC().Format(time.RFC3339) }
	want := []map[string]any{
		{"program": "Scheduled", "startedAt": rfc(now - 1*hour), "endedAt": nil, "endReason": nil, "programEndsAt": rfc(scheduledEnd)},
		{"program": "Legacy", "startedAt": rfc(now - 3*hour), "endedAt": nil, "endReason": nil, "programEndsAt": nil},
		{"program": "Removed", "startedAt": rfc(now - 5*hour), "endedAt": rfc(removedAt), "endReason": "removed", "programEndsAt": nil},
		{"program": "Overdue", "startedAt": rfc(now - 7*hour), "endedAt": rfc(overdueEnd), "endReason": "program_ended", "programEndsAt": nil},
	}
	if got, w := string(mustJSON(t, body["betaMemberships"])), string(mustJSON(t, want)); got != w {
		t.Fatalf("betaMemberships = %s\nwant %s", got, w)
	}
	if got := string(mustJSON(t, body["betaPrograms"])); got != `["Legacy","Scheduled"]` {
		t.Fatalf("betaPrograms = %s, want the active names only", got)
	}

	_, detail := doJSON(t, http.MethodGet, base+"/api/admin/users/"+userID, adminToken)
	rows, _ := detail["betaMemberships"].([]any)
	if len(rows) != 4 {
		t.Fatalf("admin detail rows = %v, want 4", rows)
	}
	first := rows[0].(map[string]any)
	if len(first) != 6 {
		t.Fatalf("admin row keys = %v, want exactly programId, program, startedAt, endedAt, endReason, creditsGranted", first)
	}
	for _, k := range []string{"programId", "program", "startedAt", "endedAt", "endReason", "creditsGranted"} {
		if _, ok := first[k]; !ok {
			t.Fatalf("admin row lacks %q: %v", k, first)
		}
	}
}

func createMembership(t *testing.T, db *gorm.DB, m sqlitex.BetaMembership) {
	t.Helper()
	if err := db.Create(&m).Error; err != nil {
		t.Fatal(err)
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
