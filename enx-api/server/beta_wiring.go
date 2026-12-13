package server

import (
	"context"

	"enx-api/adminuser"
	betaadapters "enx-api/beta/adapters"
)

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
