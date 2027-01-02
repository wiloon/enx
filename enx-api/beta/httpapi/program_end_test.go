package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

// endsAt is a valid scheduled end for the programs the tests create.
var endsAt = at.Add(30 * 24 * time.Hour).UnixMilli()

func TestCreateProgramRequiresAnEndWithinTheSafetyBound(t *testing.T) {
	e := newAdminEnv(t)
	dst := at.Add(366*24*time.Hour + 45*time.Minute).UnixMilli()
	code, body := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": "Spring", "join_credits": 250, "join_credits_expiry": neverExpiry, "ends_at": dst})
	if code != 200 || obj(t, body, "program")["ends_at"] != float64(dst) {
		t.Fatalf("create with a DST-length span = %d %v, want 200 echoing ends_at", code, body)
	}
	if _, progs := e.programs(t); progs[0].(map[string]any)["ends_at"] != float64(dst) {
		t.Fatalf("list = %v, want ends_at stored", progs)
	}

	// The non-integer forms spell a valid future instant (endsAt), so only the
	// integer check can refuse them, not the date check.
	bad := map[string]any{
		"missing":        nil,
		"string":         fmt.Sprint(endsAt),
		"fraction":       json.RawMessage(fmt.Sprintf("%d.5", endsAt)),
		"exponent":       json.RawMessage(fmt.Sprintf("%de3", endsAt/1000)),
		"now":            at.UnixMilli(),
		"past":           at.Add(-time.Hour).UnixMilli(),
		"over 367 days":  at.Add(367*24*time.Hour + time.Millisecond).UnixMilli(),
		"a year and one": at.Add(368 * 24 * time.Hour).UnixMilli(),
	}
	e.rejectsEachProgram(t, "ends_at", map[string]any{"join_credits": 250, "join_credits_expiry": neverExpiry}, bad)
	if code, _ := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": "Edge", "join_credits": 250, "join_credits_expiry": neverExpiry, "ends_at": at.Add(367 * 24 * time.Hour).UnixMilli()}); code != 200 {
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
	e.claimAll(t, token, "u1", "u2")
	*e.clock = time.UnixMilli(endsAt).Add(2 * time.Hour)

	if _, progs := e.programs(t); progs[0].(map[string]any)["ended_at"] != float64(endsAt) {
		t.Errorf("list = %v, want ended_at = ends_at", progs)
	}
	listCode, listBody := e.admin(t, "GET", fmt.Sprintf("/admin/beta/programs/%d/members", programID), nil)
	members, _ := listBody["members"].([]any)
	if listCode != 200 || len(members) != 2 {
		t.Fatalf("list members = %d %v, want 2 members", listCode, listBody)
	}
	for _, m := range members {
		if m := m.(map[string]any); m["ended_at"] != float64(endsAt) || m["end_reason"] != "program_ended" {
			t.Errorf("listed member = %v, want ended at ends_at with program_ended", m)
		}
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

	u1 := e.membership(t, "u1")
	code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/members/%d/remove", u1.Id), nil)
	if m := obj(t, body, "member"); code != 200 || m["ended_at"] != float64(endsAt) || m["end_reason"] != "program_ended" {
		t.Errorf("remove = %d %v, want ended_at = ends_at and program_ended", code, body)
	}
	// Read the removed row back before the manual end can write the same values.
	if u1 = e.membership(t, "u1"); u1.EndedAt == nil || *u1.EndedAt != endsAt || *u1.EndReason != "program_ended" {
		t.Errorf("u1 after remove = %+v, want ended_at = ends_at and program_ended", u1)
	}
	code, body = e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/end", programID), nil)
	if code != 200 || obj(t, body, "program")["ended_at"] != float64(endsAt) {
		t.Errorf("end = %d %v, want ended_at = ends_at", code, body)
	}
	if u2 := e.membership(t, "u2"); u2.EndedAt == nil || *u2.EndedAt != endsAt || *u2.EndReason != "program_ended" {
		t.Errorf("u2 after manual end = %+v", u2)
	}
	var program sqlitex.BetaProgram
	if err := e.db.First(&program, programID).Error; err != nil {
		t.Fatal(err)
	}
	if program.EndedAt == nil || *program.EndedAt != endsAt {
		t.Errorf("stored program end = %v, want %d", program.EndedAt, endsAt)
	}
}

// membership reads userID's membership row.
func (e adminEnv) membership(t *testing.T, userID string) sqlitex.BetaMembership {
	t.Helper()
	var m sqlitex.BetaMembership
	if err := e.db.Where("user_id = ?", userID).First(&m).Error; err != nil {
		t.Fatal(err)
	}
	return m
}

// A write that queued for the writer lock across ends_at is judged on the
// clock read once it holds the lock: the service samples before ends_at, the
// store's read inside the transaction sees ends_at (ADR-123 Decision 4).
func TestAdminWritesQueuedAcrossTheScheduledEndSeeTheEnd(t *testing.T) {
	ends := time.UnixMilli(endsAt)
	// setup creates a program with one claimed member and one link, then arms
	// the clock so the next transaction begins at ends_at.
	setup := func(t *testing.T) (e adminEnv, programID, linkID int, arm func()) {
		db := sqlitextest.Open(t)
		clock, arm := sqlitextest.ClockCrossingAtBegin(db, ends.Add(-time.Second), ends)
		e = newAdminEnvClock(t, db, 1000, clock)
		e.account(t, "u1", "u1@example.com")
		programID, linkID, token := e.newProgramAndLink(t, 5)
		e.claimAll(t, token, "u1")
		return e, programID, linkID, arm
	}

	t.Run("create link", func(t *testing.T) {
		e, programID, _, arm := setup(t)
		arm()
		if code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/links", programID), map[string]any{"max_claims": 1}); code != 400 {
			t.Errorf("create link = %d %v, want refused", code, body)
		}
		var n int64
		if err := e.db.Model(&sqlitex.BetaInviteLink{}).Count(&n).Error; err != nil || n != 1 {
			t.Errorf("links = %d, %v, want only the one from setup", n, err)
		}
	})
	t.Run("revoke", func(t *testing.T) {
		e, _, linkID, arm := setup(t)
		arm()
		if code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/links/%d/revoke", linkID), nil); code != 200 || obj(t, body, "link")["state"] != "program_ended" {
			t.Errorf("revoke = %d %v, want program_ended", code, body)
		}
	})
	t.Run("remove", func(t *testing.T) {
		e, _, _, arm := setup(t)
		id := e.membership(t, "u1").Id
		arm()
		code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/members/%d/remove", id), nil)
		if m := obj(t, body, "member"); code != 200 || m["ended_at"] != float64(endsAt) || m["end_reason"] != "program_ended" {
			t.Errorf("remove = %d %v, want ends_at and program_ended", code, body)
		}
		if m := e.membership(t, "u1"); m.EndedAt == nil || *m.EndedAt != endsAt || *m.EndReason != "program_ended" {
			t.Errorf("stored membership = %+v", m)
		}
	})
	t.Run("end program", func(t *testing.T) {
		e, programID, _, arm := setup(t)
		arm()
		code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/end", programID), nil)
		if code != 200 || obj(t, body, "program")["ended_at"] != float64(endsAt) {
			t.Errorf("end = %d %v, want ended_at = ends_at", code, body)
		}
		if m := e.membership(t, "u1"); m.EndedAt == nil || *m.EndedAt != endsAt {
			t.Errorf("stored membership = %+v, want ended at ends_at", m)
		}
	})
}

// With the clock at exactly ends_at both previews report program_ended and a
// claim is refused with nothing written, even when the service sampled its own
// clock before ends_at and only the store's, read inside the transaction, is
// at or after it.
func TestInviteIsEndedAtTheScheduledInstant(t *testing.T) {
	ends := time.UnixMilli(endsAt)
	for name, serviceAtEnd := range map[string]bool{
		"both at ends_at":                        true,
		"service before, transaction at ends_at": false,
	} {
		t.Run(name, func(t *testing.T) {
			db := sqlitextest.Open(t)
			// The store's clock is before ends_at until its claim transaction
			// holds the writer lock, so a read moved outside it sees "before".
			storeNow, arm := sqlitextest.ClockCrossingAtBegin(db, ends.Add(-time.Second), ends)
			serviceNow := func() time.Time { return ends.Add(-time.Second) }
			if serviceAtEnd {
				serviceNow = func() time.Time { return ends }
			}
			e := newEnvClocks(t, db, "k", serviceNow, storeNow)
			e.user(t, "u1", "a@example.com")
			e.link(t, "tok", func(p *sqlitex.BetaProgram, _ *sqlitex.BetaInviteLink) { p.EndsAt = &endsAt })
			arm()

			if serviceAtEnd {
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
	db := openPreChange(t, "ends_at", func(db *gorm.DB) {
		execSQL(t, db,
			insertUserSQL("u1", "a@example.com"),
			"INSERT INTO beta_programs (id, name, created_at, join_credits) VALUES (1, 'Old', 1, 400)",
			"INSERT INTO beta_invite_links (program_id, token, max_claims, claim_count, created_at) VALUES (1, 'old-tok', 5, 0, 1)",
		)
	})
	e := newAdminEnvOn(t, db, 1000)

	_, progs := e.programs(t)
	if len(progs) != 1 {
		t.Fatalf("list = %v, want one program", progs)
	}
	p := progs[0].(map[string]any)
	for _, key := range []string{"ends_at", "ended_at"} {
		if v, ok := p[key]; !ok || v != nil {
			t.Fatalf("list = %v, want %s present and null", progs, key)
		}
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
