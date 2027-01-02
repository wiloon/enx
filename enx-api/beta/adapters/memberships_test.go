package adapters_test

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"enx-api/beta/adapters"
	sqlitex "enx-api/schema"
)

func TestMembershipQueries(t *testing.T) {
	_, db := newStore(t)
	seedUser(t, db, "u1", "u1@example.com")
	seedUser(t, db, "u2", "u2@example.com")
	alpha := seedLink(t, db, "Alpha", "tok-a", 5)
	spring := seedLink(t, db, "Spring", "tok-s", 5)
	ended := at.Add(time.Hour).UnixMilli()
	reason := "removed"
	rows := []sqlitex.BetaMembership{
		{ProgramId: alpha.ProgramId, UserId: "u1", InviteLinkId: alpha.Id, CreditsGranted: 300, StartedAt: at.UnixMilli(), EndedAt: &ended, EndReason: &reason},
		{ProgramId: spring.ProgramId, UserId: "u1", InviteLinkId: spring.Id, CreditsGranted: 500, StartedAt: at.Add(24 * time.Hour).UnixMilli()},
		{ProgramId: alpha.ProgramId, UserId: "u2", InviteLinkId: alpha.Id, CreditsGranted: 300, StartedAt: at.UnixMilli()},
	}
	for _, m := range rows {
		if err := db.Create(&m).Error; err != nil {
			t.Fatal(err)
		}
	}
	q := adapters.NewMembershipQueries(db, func() time.Time { return at })
	ctx := context.Background()

	all, err := q.MembershipsOf(ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	got := fmt.Sprintln(len(all), all[0].Program, all[0].EndedAt == nil, all[1].Program, all[1].EndReason, all[1].CreditsGranted, all[1].EndedAt.UnixMilli() == ended)
	got = strings.TrimSpace(got)
	if want := "2 Spring true Alpha removed 300 true"; got != want {
		t.Fatalf("MembershipsOf = %s, want %s (newest first, ended kept)", got, want)
	}

	names, err := q.ActiveProgramNames(ctx, "u1")
	if err != nil || fmt.Sprint(names) != "[Spring]" {
		t.Fatalf("ActiveProgramNames(u1) = %v, %v, want [Spring]", names, err)
	}
	if names, err := q.ActiveProgramNames(ctx, "nobody"); err != nil || names == nil || len(names) != 0 {
		t.Fatalf("ActiveProgramNames(nobody) = %#v, %v, want an empty non-nil slice", names, err)
	}
}
