package adapters

import (
	"context"
	"time"

	"enx-api/beta"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

// ProgramSweeper ends the beta programs whose scheduled end has passed
// (ADR-123 Decision 6).
type ProgramSweeper struct {
	db  *gorm.DB
	now func() time.Time
}

func NewProgramSweeper(db *gorm.DB, now func() time.Time) *ProgramSweeper {
	return &ProgramSweeper{db: db, now: now}
}

// EndDuePrograms ends every running program whose ends_at has passed, one
// transaction each. A program whose transaction fails is rolled back, recorded
// in the run's Errors and left for the next pass; only a failure to list the
// candidates, or a cancelled ctx, aborts the pass.
func (s *ProgramSweeper) EndDuePrograms(ctx context.Context) (beta.ProgramSweep, error) {
	var run beta.ProgramSweep
	ids, err := s.DueProgramIDs(ctx)
	if err != nil {
		return run, err
	}
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return run, err
		}
		ended, err := s.EndDueProgram(ctx, id)
		switch {
		case err != nil:
			run.Errors = append(run.Errors, err)
		case ended != nil:
			run.Ended = append(run.Ended, *ended)
		}
	}
	return run, nil
}

// DueProgramIDs lists the candidates: running programs whose ends_at has passed.
func (s *ProgramSweeper) DueProgramIDs(ctx context.Context) ([]int64, error) {
	var ids []int64
	err := s.db.WithContext(ctx).Model(&sqlitex.BetaProgram{}).
		Where("ended_at IS NULL AND ends_at IS NOT NULL AND ends_at <= ?", s.now().UnixMilli()).
		Order("id").Pluck("id", &ids).Error
	return ids, err
}

// EndDueProgram rechecks the program inside one writer transaction and, if it
// is still due, ends it and its active memberships at its ends_at with reason
// program_ended. A program no longer due, extended after the candidates were
// listed for one, is skipped: the result is nil.
func (s *ProgramSweeper) EndDueProgram(ctx context.Context, id int64) (*beta.EndedProgram, error) {
	var ended *beta.EndedProgram
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var p sqlitex.BetaProgram
		found := tx.Where("id = ? AND ended_at IS NULL AND ends_at IS NOT NULL AND ends_at <= ?", id, s.now().UnixMilli()).
			Limit(1).Find(&p)
		if found.Error != nil {
			return found.Error
		}
		if found.RowsAffected == 0 {
			return nil
		}
		end := *p.EndsAt
		if err := tx.Model(&sqlitex.BetaProgram{}).Where("id = ?", id).Update("ended_at", end).Error; err != nil {
			return err
		}
		res := tx.Model(&sqlitex.BetaMembership{}).Where("program_id = ? AND ended_at IS NULL", id).
			Updates(map[string]any{"ended_at": end, "end_reason": beta.EndReasonProgramEnded})
		if res.Error != nil {
			return res.Error
		}
		ended = &beta.EndedProgram{ProgramID: id, Memberships: res.RowsAffected}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return ended, nil
}
