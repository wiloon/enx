package main

import (
	"context"
	"testing"
	"time"

	"enx-api/beta/adapters"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"
)

// The beta program end job sweeps as soon as it starts, without waiting for
// the hourly tick.
func TestBetaProgramEndJobEndsAnOverdueProgramInItsStartupPass(t *testing.T) {
	db := sqlitextest.Open(t)
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	endsAt := now.Add(-time.Hour).UnixMilli()
	for _, row := range []any{
		&sqlitex.User{Id: "u1", AuthSubject: "sub_u1", Email: "u1@example.com", Status: "active", CreatedAt: now},
		&sqlitex.BetaProgram{Id: 1, Name: "Spring", JoinCredits: 100, CreatedAt: 1, EndsAt: &endsAt},
		&sqlitex.BetaMembership{ProgramId: 1, UserId: "u1", CreditsGranted: 100, StartedAt: 1},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		runBetaProgramEnd(ctx, adapters.NewProgramSweeper(db, func() time.Time { return now }))
	}()
	t.Cleanup(func() { cancel(); <-done })

	deadline := time.Now().Add(5 * time.Second)
	for {
		var m sqlitex.BetaMembership
		if err := db.Where("user_id = ?", "u1").First(&m).Error; err != nil {
			t.Fatal(err)
		}
		if m.EndedAt != nil {
			var p sqlitex.BetaProgram
			if err := db.First(&p, 1).Error; err != nil || p.EndedAt == nil || *p.EndedAt != endsAt || *m.EndedAt != endsAt || *m.EndReason != "program_ended" {
				t.Fatalf("program %+v, membership %+v, %v; want both ended at ends_at", p, m, err)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the startup pass did not end the overdue program")
		}
		time.Sleep(10 * time.Millisecond)
	}
}
