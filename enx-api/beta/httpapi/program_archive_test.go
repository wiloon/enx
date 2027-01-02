package httpapi_test

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/beta"
	"enx-api/beta/adapters"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func TestArchiveProgramLifecycle(t *testing.T) {
	for _, scheduled := range []bool{false, true} {
		t.Run(fmt.Sprintf("scheduled=%t", scheduled), func(t *testing.T) {
			e := newAdminEnv(t)
			e.account(t, "u1", "u1@example.com")
			e.account(t, "u2", "u2@example.com")
			id, _, token := e.newProgramAndLink(t, 5)
			e.claimAll(t, token, "u1")
			path := fmt.Sprintf("/admin/beta/programs/%d", id)
			end := endsAt
			if scheduled {
				*e.clock = time.UnixMilli(end)
			} else {
				end = e.clock.UnixMilli()
				if code, body := e.admin(t, "POST", path+"/end", nil); code != 200 {
					t.Fatal(code, body)
				}
			}
			snapshot := func() []any {
				t.Helper()
				rows := []any{&[]sqlitex.BetaInviteLink{}, &[]sqlitex.BetaMembership{}, &[]sqlitex.BetaClaimRecord{}, &[]sqlitex.CreditTransaction{}, &[]sqlitex.CreditAccount{}}
				for _, row := range rows {
					if err := e.db.Find(row).Error; err != nil {
						t.Fatal(err)
					}
				}
				return rows
			}
			before := snapshot()
			code, members := e.admin(t, "GET", path+"/members", nil)
			if code != 200 {
				t.Fatal(code, members)
			}
			link := listLink(t, e, id)
			archived := float64(e.clock.UnixMilli())
			check := func(action string, want any) {
				t.Helper()
				code, body := e.admin(t, "POST", path+"/"+action, nil)
				if code != 200 {
					t.Fatalf("%s = %d %v", action, code, body)
				}
				p := obj(t, body, "program")
				if v, ok := p["archived_at"]; !ok || v != want || p["ended_at"] != float64(end) || p["ends_at"] != float64(endsAt) {
					t.Fatalf("%s program = %v", action, p)
				}
				_, programs := e.programs(t)
				if len(programs) != 1 || !reflect.DeepEqual(programs[0], p) {
					t.Fatalf("list = %v, response = %v", programs, p)
				}
				var stored sqlitex.BetaProgram
				if err := e.db.First(&stored, id).Error; err != nil {
					t.Fatal(err)
				}
				if scheduled && stored.EndedAt != nil || !scheduled && (stored.EndedAt == nil || *stored.EndedAt != end) {
					t.Fatalf("stored end = %v", stored.EndedAt)
				}
				if !reflect.DeepEqual(snapshot(), before) {
					t.Fatal("archive action changed related rows")
				}
				code, current := e.admin(t, "GET", path+"/members", nil)
				if code != 200 || !reflect.DeepEqual(current, members) || !reflect.DeepEqual(listLink(t, e, id), link) {
					t.Fatal("member or link state changed")
				}
			}
			check("archive", archived)
			*e.clock = e.clock.Add(time.Hour)
			check("archive", archived)
			check("restore", nil)
			check("restore", nil)
			for _, req := range []struct {
				method, path string
				body         any
				want         int
			}{
				{"PATCH", path, map[string]any{"ends_at": endsAt + 86400000}, 400},
				{"POST", path + "/links", map[string]any{"max_claims": 1}, 400},
				{"POST", "/beta/invites/" + token + "/claim", nil, 409},
			} {
				code, body := e.call(t, req.method, req.path, "u2", true, req.body)
				if code != req.want {
					t.Fatalf("%s = %d %v", req.path, code, body)
				}
			}
			if !strings.Contains(e.logs.String(), "action=archive_program") || !strings.Contains(e.logs.String(), "action=restore_program") {
				t.Fatal("missing audit actions")
			}
			if scheduled {
				check("archive", float64(e.clock.UnixMilli()))
				result, err := adapters.NewProgramSweeper(e.db, func() time.Time { return *e.clock }).EndDuePrograms(context.Background())
				if err != nil || len(result.Errors) != 0 || len(result.Ended) != 1 {
					t.Fatalf("sweep = %+v %v", result, err)
				}
				var stored sqlitex.BetaProgram
				if err := e.db.First(&stored, id).Error; err != nil {
					t.Fatal(err)
				}
				if stored.EndedAt == nil || *stored.EndedAt != end || stored.ArchivedAt == nil || *stored.ArchivedAt != e.clock.UnixMilli() {
					t.Fatalf("swept program = %+v", stored)
				}
				m := e.membership(t, "u1")
				if m.EndedAt == nil || *m.EndedAt != end || m.EndReason == nil || *m.EndReason != "program_ended" {
					t.Fatalf("swept membership = %+v", m)
				}
			}
		})
	}
}

func TestArchiveProgramRefusals(t *testing.T) {
	e := newAdminEnv(t)
	id, _, _ := e.newProgramAndLink(t, 5)
	for _, action := range []string{"archive", "restore"} {
		path := fmt.Sprintf("/admin/beta/programs/%d/%s", id, action)
		if code, body := e.call(t, "POST", path, "u1", false, nil); code != 403 {
			t.Fatal(code, body)
		}
		if code, body := e.admin(t, "POST", "/admin/beta/programs/999/"+action, nil); code != 404 {
			t.Fatal(code, body)
		}
	}
	if code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/archive", id), nil); code != 400 {
		t.Fatal(code, body)
	}
}

func TestArchiveMigrationDefaultsToNull(t *testing.T) {
	db := openPreChange(t, "archived_at", func(db *gorm.DB) {
		execSQL(t, db, "INSERT INTO beta_programs (id, name, created_at, join_credits) VALUES (1, 'Old', 1, 400)")
	})
	e := newAdminEnvOn(t, db, 1000)
	_, programs := e.programs(t)
	if len(programs) != 1 {
		t.Fatal(programs)
	}
	if v, ok := programs[0].(map[string]any)["archived_at"]; !ok || v != nil {
		t.Fatal(programs)
	}
}

func TestArchiveProgramConcurrentRetries(t *testing.T) {
	e := newAdminEnv(t)
	id, _, _ := e.newProgramAndLink(t, 5)
	end := time.UnixMilli(endsAt)
	var ticks atomic.Int64
	admin := beta.NewAdmin(adapters.NewAdminStore(e.db), func() time.Time {
		return end.Add(time.Duration(ticks.Add(1)) * time.Millisecond)
	})
	for _, archived := range []bool{true, false} {
		type result struct {
			p   beta.Program
			err error
		}
		results := make(chan result, 8)
		for i := 0; i < cap(results); i++ {
			go func() {
				p, err := admin.SetProgramArchived(context.Background(), int64(id), archived)
				results <- result{p, err}
			}()
		}
		batch := make([]result, cap(results))
		for i := range batch {
			batch[i] = <-results
		}
		for _, r := range batch {
			if r.err != nil {
				t.Fatal(r.err)
			}
			if r.p.EndedAt == nil || !r.p.EndedAt.Equal(end) {
				t.Fatalf("effective end = %v", r.p.EndedAt)
			}
			if archived {
				if r.p.ArchivedAt == nil || !r.p.ArchivedAt.Equal(end.Add(time.Millisecond)) {
					t.Fatalf("archive timestamp = %v", r.p.ArchivedAt)
				}
			} else if r.p.ArchivedAt != nil {
				t.Fatalf("restore timestamp = %v", r.p.ArchivedAt)
			}
		}
		_, programs := e.programs(t)
		want := any(nil)
		if archived {
			want = float64(end.UnixMilli() + 1)
		}
		if programs[0].(map[string]any)["archived_at"] != want {
			t.Fatal(programs)
		}
	}
}

func TestArchiveChecksClockUnderWriterLock(t *testing.T) {
	end := time.UnixMilli(endsAt)
	db := sqlitextest.Open(t)
	clock, arm := sqlitextest.ClockCrossingAtBegin(db, end.Add(-time.Second), end)
	e := newAdminEnvClock(t, db, 1000, clock)
	id, _, _ := e.newProgramAndLink(t, 5)
	arm()
	code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/archive", id), nil)
	if code != 200 || obj(t, body, "program")["archived_at"] != float64(endsAt) {
		t.Fatal(code, body)
	}
}

func TestProgramResponsesIncludeNullArchiveState(t *testing.T) {
	e := newAdminEnv(t)
	code, body := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": "Archive default", "join_credits": 1000, "join_credits_expiry": neverExpiry, "ends_at": endsAt})
	check := func(code int, body map[string]any) {
		t.Helper()
		if code != 200 {
			t.Fatal(code, body)
		}
		if v, ok := obj(t, body, "program")["archived_at"]; !ok || v != nil {
			t.Fatal(body)
		}
	}
	check(code, body)
	id := int(obj(t, body, "program")["id"].(float64))
	check(e.extend(t, id, map[string]any{"ends_at": endsAt + 1000}))
	check(e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/end", id), nil))
}
