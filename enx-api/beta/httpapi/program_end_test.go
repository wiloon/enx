package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"enx-api/utils/sqlitex"
)

// endsAt is a valid scheduled end for the programs the tests create.
var endsAt = at.Add(30 * 24 * time.Hour).UnixMilli()

func TestCreateProgramRequiresAnEndWithinTheSafetyBound(t *testing.T) {
	e := newAdminEnv(t)
	dst := at.Add(366*24*time.Hour + 45*time.Minute).UnixMilli()
	code, body := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": "Spring", "join_credits": 250, "ends_at": dst})
	if code != 200 || obj(t, body, "program")["ends_at"] != float64(dst) {
		t.Fatalf("create with a DST-length span = %d %v, want 200 echoing ends_at", code, body)
	}
	if _, progs := e.programs(t); progs[0].(map[string]any)["ends_at"] != float64(dst) {
		t.Fatalf("list = %v, want ends_at stored", progs)
	}

	bad := map[string]any{
		"missing":        nil,
		"string":         "1790000000000",
		"fraction":       json.RawMessage("1790000000000.5"),
		"exponent":       json.RawMessage("1.79e12"),
		"now":            at.UnixMilli(),
		"past":           at.Add(-time.Hour).UnixMilli(),
		"over 367 days":  at.Add(367*24*time.Hour + time.Millisecond).UnixMilli(),
		"a year and one": at.Add(368 * 24 * time.Hour).UnixMilli(),
	}
	for name, v := range bad {
		t.Run(name, func(t *testing.T) {
			req := map[string]any{"name": "Bad", "join_credits": 250}
			if v != nil {
				req["ends_at"] = v
			}
			if code, body := e.admin(t, "POST", "/admin/beta/programs", req); code != 400 {
				t.Fatalf("create = %d %v, want 400", code, body)
			}
			if _, progs := e.programs(t); len(progs) != 1 {
				t.Fatalf("programs = %d, want only the valid one", len(progs))
			}
		})
	}
	if code, _ := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": "Edge", "join_credits": 250, "ends_at": at.Add(367 * 24 * time.Hour).UnixMilli()}); code != 200 {
		t.Errorf("exactly 367 days = %d, want 200", code)
	}
}

// After ends_at and before any sweep, the admin routes treat the program as
// ended and keep the scheduled instant.
func TestAdminTreatsAProgramPastItsEndAsEndedBeforeAnySweep(t *testing.T) {
	e := newAdminEnv(t)
	e.account(t, "u1", "u1@example.com")
	e.account(t, "u2", "u2@example.com")
	programID, linkID, token := e.newProgramAndLink(t, 5)
	for _, u := range []string{"u1", "u2"} {
		if code, body := e.call(t, "POST", "/beta/invites/"+token+"/claim", u, false, nil); code != 200 {
			t.Fatalf("claim by %s = %d %v", u, code, body)
		}
	}
	*e.clock = time.UnixMilli(endsAt).Add(2 * time.Hour)

	if _, progs := e.programs(t); progs[0].(map[string]any)["ended_at"] != float64(endsAt) {
		t.Errorf("list = %v, want ended_at = ends_at", progs)
	}
	if code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/links", programID), map[string]any{"max_claims": 1}); code != 400 {
		t.Errorf("create link = %d %v, want refused", code, body)
	}
	if l := listLink(t, e, programID); l["state"] != "program_ended" {
		t.Errorf("listed link = %v, want program_ended", l)
	}
	if code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/links/%d/revoke", linkID), nil); code != 200 || obj(t, body, "link")["state"] != "program_ended" {
		t.Errorf("revoke = %d %v, want program_ended", code, body)
	}

	var u1, u2 sqlitex.BetaMembership
	e.db.Where("user_id = ?", "u1").First(&u1)
	code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/members/%d/remove", u1.Id), nil)
	if m := obj(t, body, "member"); code != 200 || m["ended_at"] != float64(endsAt) || m["end_reason"] != "program_ended" {
		t.Errorf("remove = %d %v, want ended_at = ends_at and program_ended", code, body)
	}
	code, body = e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/end", programID), nil)
	if code != 200 || obj(t, body, "program")["ended_at"] != float64(endsAt) {
		t.Errorf("end = %d %v, want ended_at = ends_at", code, body)
	}
	e.db.Where("user_id = ?", "u2").First(&u2)
	if u2.EndedAt == nil || *u2.EndedAt != endsAt || *u2.EndReason != "program_ended" {
		t.Errorf("u2 after manual end = %+v", u2)
	}
	var program sqlitex.BetaProgram
	e.db.First(&program, programID)
	if *program.EndedAt != endsAt {
		t.Errorf("stored program end = %d, want %d", *program.EndedAt, endsAt)
	}
}

// With the clock at exactly ends_at both previews report program_ended and a
// claim is refused with nothing written, even when the service sampled its own
// clock before ends_at and only the store's, read inside the transaction, is
// at or after it.
func TestInviteIsEndedAtTheScheduledInstant(t *testing.T) {
	ends := time.UnixMilli(endsAt)
	for name, clocks := range map[string]struct{ service, store time.Time }{
		"both at ends_at":                        {ends, ends},
		"service before, transaction at ends_at": {ends.Add(-time.Second), ends},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnvSplitClock(t, func() time.Time { return clocks.service }, func() time.Time { return clocks.store })
			e.user(t, "u1", "a@example.com")
			e.link(t, "tok", func(p *sqlitex.BetaProgram, _ *sqlitex.BetaInviteLink) { p.EndsAt = &endsAt })

			if clocks.service.Equal(ends) {
				if code, body, _ := e.do(t, "GET", "/api/beta/invite-previews/tok", ""); code != 200 || body["state"] != "program_ended" {
					t.Errorf("public preview = %d %v, want program_ended", code, body)
				}
				if code, body, _ := e.do(t, "GET", "/beta/invites/tok", "u1"); code != 200 || body["state"] != "program_ended" {
					t.Errorf("preview = %d %v, want program_ended", code, body)
				}
			}
			code, body, _ := e.do(t, "POST", "/beta/invites/tok/claim", "u1")
			if code != http.StatusConflict || body["code"] != "program_ended" {
				t.Errorf("claim = %d %v, want 409 program_ended", code, body)
			}
			if n := e.writes(t); n != 0 {
				t.Errorf("claim left %d writes behind", n)
			}
		})
	}
}

// A program from before ends_at existed has no scheduled end: it migrates,
// lists ends_at null, can be claimed, and is refused once ended by hand.
func TestPreChangeProgramHasNoEndDateAndIsEndedByHandOnly(t *testing.T) {
	path := filepath.Join(t.TempDir(), "enx.db")
	previous := sqlitex.DB
	t.Cleanup(func() { sqlitex.DB = previous })
	db, err := sqlitex.InitWithLogLevel(path, "warn")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("ALTER TABLE beta_programs DROP COLUMN ends_at").Error; err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		"INSERT INTO users (id, auth_subject, email, status, created_at) VALUES ('u1', 'sub_u1', 'a@example.com', 'active', 1)",
		"INSERT INTO beta_programs (id, name, created_at, join_credits) VALUES (1, 'Old', 1, 400)",
		"INSERT INTO beta_invite_links (program_id, token, max_claims, claim_count, created_at) VALUES (1, 'old-tok', 5, 0, 1)",
	} {
		if err := db.Exec(q).Error; err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	closeDB(t, db)

	db, err = sqlitex.InitWithLogLevel(path, "warn")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeDB(t, db) })
	e := newAdminEnvOn(t, db, 1000)

	if _, progs := e.programs(t); len(progs) != 1 || progs[0].(map[string]any)["ends_at"] != nil || progs[0].(map[string]any)["ended_at"] != nil {
		t.Fatalf("list = %v, want ends_at null and not ended", progs)
	}
	if code, body := e.call(t, "POST", "/beta/invites/old-tok/claim", "u1", false, nil); code != 200 {
		t.Fatalf("claim = %d %v, want 200", code, body)
	}
	if code, body := e.admin(t, "POST", "/admin/beta/programs/1/end", nil); code != 200 {
		t.Fatalf("end = %d %v", code, body)
	}
	e.account(t, "u2", "u2@example.com")
	if code, body := e.call(t, "POST", "/beta/invites/old-tok/claim", "u2", false, nil); code != 409 || body["code"] != "program_ended" {
		t.Errorf("claim after manual end = %d %v, want 409 program_ended", code, body)
	}
}
