package adapters

import (
	"context"
	"time"

	"enx-api/beta"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

// MembershipQueries reads a user's beta memberships.
type MembershipQueries struct{ db *gorm.DB }

func NewMembershipQueries(db *gorm.DB) *MembershipQueries { return &MembershipQueries{db: db} }

type membershipRow struct {
	ProgramId      int64
	Name           string
	StartedAt      int64
	EndedAt        *int64
	EndReason      *string
	CreditsGranted int64
}

// MembershipsOf returns every membership of the user, ended ones included,
// newest first.
func (q *MembershipQueries) MembershipsOf(ctx context.Context, userID string) ([]beta.UserMembership, error) {
	var rows []membershipRow
	err := q.db.WithContext(ctx).Model(&sqlitex.BetaMembership{}).
		Select("beta_memberships.program_id, beta_programs.name, beta_memberships.started_at, "+
			"beta_memberships.ended_at, beta_memberships.end_reason, beta_memberships.credits_granted").
		Joins("JOIN beta_programs ON beta_programs.id = beta_memberships.program_id").
		Where("beta_memberships.user_id = ?", userID).
		Order("beta_memberships.started_at DESC, beta_memberships.id DESC").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	out := make([]beta.UserMembership, len(rows))
	for i, r := range rows {
		out[i] = beta.UserMembership{
			ProgramID: r.ProgramId, Program: r.Name, StartedAt: time.UnixMilli(r.StartedAt),
			EndedAt: msPtr(r.EndedAt), CreditsGranted: r.CreditsGranted,
		}
		if r.EndReason != nil {
			out[i].EndReason = *r.EndReason
		}
	}
	return out, nil
}

// ActiveProgramNames returns the names of the programs the user is in now,
// an empty (non-nil) slice when there are none.
func (q *MembershipQueries) ActiveProgramNames(ctx context.Context, userID string) ([]string, error) {
	names := []string{}
	err := q.db.WithContext(ctx).Model(&sqlitex.BetaMembership{}).
		Joins("JOIN beta_programs ON beta_programs.id = beta_memberships.program_id").
		Where("beta_memberships.user_id = ? AND beta_memberships.ended_at IS NULL", userID).
		Order("beta_memberships.started_at, beta_memberships.id").
		Pluck("beta_programs.name", &names).Error
	return names, err
}
