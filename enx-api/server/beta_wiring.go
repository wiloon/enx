package server

import (
	"context"
	"time"

	"enx-api/adminuser"
	betaadapters "enx-api/beta/adapters"
	"enx-api/config"
	"enx-api/email"

	"gorm.io/gorm"
)

// NewBetaWelcomeMailer configures the claim path and the background delivery job.
func NewBetaWelcomeMailer(db *gorm.DB, cfg *config.Config, sender *email.Sender) *betaadapters.WelcomeMailer {
	return betaadapters.NewWelcomeMailer(db, sender, cfg.Beta, cfg.App.FrontendBaseURL, time.Now)
}

// adminMemberships feeds the admin user detail from the beta memberships
// query (ADR-102 Decision 7).
type adminMemberships struct {
	q *betaadapters.MembershipQueries
}

func (a adminMemberships) MembershipsOf(ctx context.Context, userID string) ([]adminuser.Membership, error) {
	rows, err := a.q.MembershipsOf(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := make([]adminuser.Membership, len(rows))
	for i, r := range rows {
		out[i] = adminuser.Membership{
			ProgramID: r.ProgramID, Program: r.Program, StartedAt: r.StartedAt,
			EndedAt: r.EndedAt, EndReason: r.EndReason, CreditsGranted: r.CreditsGranted,
		}
	}
	return out, nil
}
