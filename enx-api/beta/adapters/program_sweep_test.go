package adapters_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"enx-api/beta"
	"enx-api/beta/adapters"
	sqlitex "enx-api/schema"

	"gorm.io/gorm"
)

// seedProgram creates a program ending at endsAt (nil for a legacy one) and
// returns its id.
func seedProgram(t *testing.T, db *gorm.DB, name string, endsAt *time.Time) int64 {
	t.Helper()
	p := sqlitex.BetaProgram{Name: name, JoinCredits: joinCredits, CreatedAt: at.UnixMilli()}
	if endsAt != nil {
		ms := endsAt.UnixMilli()
		p.EndsAt = &ms
	}
	if err := db.Create(&p).Error; err != nil {
		t.Fatal(err)
	}
	return p.Id
}

// seedMember adds a membership of programID for userID; ended and reason leave
// it removed when set.
func seedMember(t *testing.T, db *gorm.DB, programID int64, userID string, ended *time.Time, reason string) {
	t.Helper()
	seedUser(t, db, userID, userID+"@example.com")
	m := sqlitex.BetaMembership{ProgramId: programID, UserId: userID, CreditsGranted: joinCredits, StartedAt: at.UnixMilli()}
	if ended != nil {
		ms := ended.UnixMilli()
		m.EndedAt, m.EndReason = &ms, &reason
	}
	if err := db.Create(&m).Error; err != nil {
		t.Fatal(err)
	}
}

func newSweeper(db *gorm.DB) *adapters.ProgramSweeper {
	return adapters.NewProgramSweeper(db, func() time.Time { return at })
}

func program(t *testing.T, db *gorm.DB, id int64) sqlitex.BetaProgram {
	t.Helper()
	var p sqlitex.BetaProgram
	if err := db.First(&p, id).Error; err != nil {
		t.Fatal(err)
	}
	return p
}

func member(t *testing.T, db *gorm.DB, userID string) sqlitex.BetaMembership {
	t.Helper()
	var m sqlitex.BetaMembership
	if err := db.Where("user_id = ?", userID).First(&m).Error; err != nil {
		t.Fatal(err)
	}
	return m
}

func wantEnded(t *testing.T, label string, ended *int64, reason *string, want time.Time) {
	t.Helper()
	if ended == nil || *ended != want.UnixMilli() || reason == nil || *reason != beta.EndReasonProgramEnded {
		t.Errorf("%s ended_at/reason = %v/%v, want %d/program_ended", label, ended, reason, want.UnixMilli())
	}
}

func TestSweepEndsDueProgramsAtTheirScheduledEnd(t *testing.T) {
	_, db := newStore(t)
	due := at.Add(-48 * time.Hour)
	removed := at.Add(-72 * time.Hour)
	dueID := seedProgram(t, db, "Due", &due)
	futureEnd := at.Add(time.Hour)
	futureID := seedProgram(t, db, "Future", &futureEnd)
	legacyID := seedProgram(t, db, "Legacy", nil)
	seedMember(t, db, dueID, "a", nil, "")
	seedMember(t, db, dueID, "b", &removed, beta.EndReasonRemoved)
	seedMember(t, db, futureID, "c", nil, "")
	seedMember(t, db, legacyID, "d", nil, "")
	if err := db.Create(&sqlitex.CreditAccount{UserId: "a", BetaBalance: 77}).Error; err != nil {
		t.Fatal(err)
	}
	grant := sqlitex.CreditTransaction{Id: "beta:a", UserId: "a", Type: "GRANT_BETA", Amount: joinCredits, BalanceAfter: joinCredits, Note: "Due", CreatedAt: due.UnixMilli()}
	if err := db.Create(&grant).Error; err != nil {
		t.Fatal(err)
	}
	wantGrantKept := func(label string) {
		t.Helper()
		var got []sqlitex.CreditTransaction
		if err := db.Where("type = ?", "GRANT_BETA").Find(&got).Error; err != nil || len(got) != 1 || got[0] != grant {
			t.Errorf("%s: GRANT_BETA rows = %+v, %v, want the seeded row unchanged", label, got, err)
		}
	}
	sweeper := newSweeper(db)

	run, err := sweeper.EndDuePrograms(context.Background())
	if err != nil || len(run.Ended) != 1 || run.Ended[0].ProgramID != dueID || run.Ended[0].Memberships != 1 || len(run.Errors) != 0 {
		t.Fatalf("sweep = %+v, %v, want only the due program ended with 1 membership", run, err)
	}
	p := program(t, db, dueID)
	if p.EndedAt == nil || *p.EndedAt != due.UnixMilli() {
		t.Errorf("due program ended_at = %v, want ends_at %d, not the sweep time", p.EndedAt, due.UnixMilli())
	}
	a := member(t, db, "a")
	wantEnded(t, "active member", a.EndedAt, a.EndReason, due)
	if b := member(t, db, "b"); b.EndedAt == nil || *b.EndedAt != removed.UnixMilli() || *b.EndReason != beta.EndReasonRemoved {
		t.Errorf("removed member = %+v, want its own date and reason", b)
	}
	if program(t, db, futureID).EndedAt != nil || program(t, db, legacyID).EndedAt != nil ||
		member(t, db, "c").EndedAt != nil || member(t, db, "d").EndedAt != nil {
		t.Error("a future or NULL ends_at program was touched")
	}
	var acct sqlitex.CreditAccount
	if err := db.Where("user_id = ?", "a").First(&acct).Error; err != nil || acct.BetaBalance != 77 {
		t.Errorf("balance = %d, %v, want 77 untouched", acct.BetaBalance, err)
	}

	wantGrantKept("after the first sweep")

	again, err := sweeper.EndDuePrograms(context.Background())
	if err != nil || len(again.Ended) != 0 {
		t.Errorf("second sweep = %+v, %v, want nothing", again, err)
	}
	if a2 := member(t, db, "a"); *a2.EndedAt != due.UnixMilli() {
		t.Errorf("second sweep changed the membership: %+v", a2)
	}
	wantGrantKept("after the second sweep")
}

// An admin extends the program after the sweep selected it: the per-program
// transaction rereads the row and skips it.
func TestSweepSkipsAProgramExtendedAfterSelection(t *testing.T) {
	_, db := newStore(t)
	due := at.Add(-time.Hour)
	id := seedProgram(t, db, "Due", &due)
	seedMember(t, db, id, "a", nil, "")
	sweeper := newSweeper(db)

	candidates, err := sweeper.DueProgramIDs(context.Background())
	if err != nil || len(candidates) != 1 || candidates[0] != id {
		t.Fatalf("candidates = %v, %v, want [%d]", candidates, err, id)
	}
	newEnd := at.Add(24 * time.Hour)
	if _, err := adapters.NewAdminStore(db).ExtendProgram(context.Background(), id, newEnd, func() time.Time { return at.Add(-2 * time.Hour) }); err != nil {
		t.Fatalf("extend: %v", err)
	}
	ended, err := sweeper.EndDueProgram(context.Background(), id)
	if err != nil || ended != nil {
		t.Fatalf("EndDueProgram = %v, %v, want skipped", ended, err)
	}
	if p := program(t, db, id); p.EndedAt != nil || *p.EndsAt != newEnd.UnixMilli() {
		t.Errorf("program = %+v, want running with the extended end", p)
	}
	if member(t, db, "a").EndedAt != nil {
		t.Error("membership was ended for an extended program")
	}
}

// A program whose transaction fails keeps its memberships; the others still end.
func TestSweepFailureRollsBackThatProgramAndContinues(t *testing.T) {
	_, db := newStore(t)
	due := at.Add(-time.Hour)
	badID := seedProgram(t, db, "Bad", &due)
	goodID := seedProgram(t, db, "Good", &due)
	seedMember(t, db, badID, "a", nil, "")
	seedMember(t, db, goodID, "b", nil, "")
	trigger := fmt.Sprintf(`CREATE TRIGGER fail_end BEFORE UPDATE ON beta_memberships
		WHEN NEW.program_id = %d BEGIN SELECT RAISE(ABORT, 'injected failure'); END`, badID)
	if err := db.Exec(trigger).Error; err != nil {
		t.Fatal(err)
	}

	run, err := newSweeper(db).EndDuePrograms(context.Background())
	if err != nil {
		t.Fatalf("sweep = %v, want the failure reported in the run, not aborting it", err)
	}
	if len(run.Errors) != 1 || len(run.Ended) != 1 || run.Ended[0].ProgramID != goodID {
		t.Fatalf("run = %+v, want one error and only the good program ended", run)
	}
	if program(t, db, badID).EndedAt != nil || member(t, db, "a").EndedAt != nil {
		t.Error("the failed program was partly ended")
	}
	if program(t, db, goodID).EndedAt == nil || member(t, db, "b").EndedAt == nil {
		t.Error("the other due program was not ended")
	}

	// Recovery: with the failure gone, the next pass ends the failed program at
	// its scheduled end.
	if err := db.Exec("DROP TRIGGER fail_end").Error; err != nil {
		t.Fatal(err)
	}
	next, err := newSweeper(db).EndDuePrograms(context.Background())
	if err != nil || len(next.Errors) != 0 || len(next.Ended) != 1 || next.Ended[0].ProgramID != badID || next.Ended[0].Memberships != 1 {
		t.Fatalf("next pass = %+v, %v, want only the failed program ended", next, err)
	}
	if p := program(t, db, badID); p.EndedAt == nil || *p.EndedAt != due.UnixMilli() {
		t.Errorf("recovered program ended_at = %v, want ends_at %d", p.EndedAt, due.UnixMilli())
	}
	a := member(t, db, "a")
	wantEnded(t, "recovered member", a.EndedAt, a.EndReason, due)
}

func TestReadsTreatAMembershipOfAPastDueProgramAsEnded(t *testing.T) {
	_, db := newStore(t)
	due := at.Add(-time.Hour)
	removed := at.Add(-5 * time.Hour)
	futureEnd := at.Add(time.Hour)
	dueID := seedProgram(t, db, "Due", &due)
	runningID := seedProgram(t, db, "Running", &futureEnd)
	seedMember(t, db, dueID, "u1", nil, "")
	seedMember(t, db, dueID, "u2", &removed, beta.EndReasonRemoved)
	if err := db.Create(&sqlitex.BetaMembership{ProgramId: runningID, UserId: "u1", CreditsGranted: 1, StartedAt: at.UnixMilli() + 1}).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	q := adapters.NewMembershipQueries(db, func() time.Time { return at })

	all, err := q.MembershipsOf(ctx, "u1")
	if err != nil || len(all) != 2 {
		t.Fatalf("MembershipsOf(u1) = %v, %v", all, err)
	}
	if all[0].Program != "Running" || all[0].EndedAt != nil {
		t.Errorf("running membership = %+v, want still active", all[0])
	}
	if got := all[1]; got.EndedAt == nil || !got.EndedAt.Equal(due) || got.EndReason != beta.EndReasonProgramEnded {
		t.Errorf("due membership = %+v, want ended at ends_at with program_ended", got)
	}
	u2, err := q.MembershipsOf(ctx, "u2")
	if err != nil || len(u2) != 1 || !u2[0].EndedAt.Equal(removed) || u2[0].EndReason != beta.EndReasonRemoved {
		t.Errorf("removed membership = %+v, %v, want its own date and reason", u2, err)
	}
	if names, err := q.ActiveProgramNames(ctx, "u1"); err != nil || fmt.Sprint(names) != "[Running]" {
		t.Errorf("ActiveProgramNames(u1) = %v, %v, want [Running]", names, err)
	}

	members, err := adapters.NewAdminStore(db).ListMembers(ctx, dueID, at)
	if err != nil || len(members) != 2 {
		t.Fatalf("ListMembers = %v, %v", members, err)
	}
	if m := members[0]; m.EndedAt == nil || !m.EndedAt.Equal(due) || m.EndReason != beta.EndReasonProgramEnded {
		t.Errorf("listed active member = %+v, want ended at ends_at with program_ended", m)
	}
	if m := members[1]; !m.EndedAt.Equal(removed) || m.EndReason != beta.EndReasonRemoved {
		t.Errorf("listed removed member = %+v, want its own date and reason", m)
	}
}
