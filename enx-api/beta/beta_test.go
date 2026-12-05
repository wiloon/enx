package beta_test

import (
	"testing"
	"time"

	"enx-api/beta"
)

var now = time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

func open() beta.Snapshot {
	return beta.Snapshot{Found: true, MaxClaims: 2, AccountEmail: "a@example.com", IdentityKey: "k"}
}

func TestEvaluateStatesInPrecedenceOrder(t *testing.T) {
	past := now.Add(-time.Second)
	tests := []struct {
		name   string
		mutate func(*beta.Snapshot)
		credit int64
		want   beta.State
	}{
		{"claimable", func(*beta.Snapshot) {}, 500, beta.StateClaimable},
		{"not found beats all", func(s *beta.Snapshot) { *s = beta.Snapshot{ProgramEnded: true} }, 0, beta.StateNotFound},
		{"program ended beats unavailable", func(s *beta.Snapshot) { s.ProgramEnded = true; s.IdentityKey = "" }, 500, beta.StateProgramEnded},
		{"no HMAC", func(s *beta.Snapshot) { s.IdentityKey = "" }, 500, beta.StateUnavailable},
		{"blank email", func(s *beta.Snapshot) { s.AccountEmail = "  " }, 500, beta.StateUnavailable},
		{"no credits configured", func(*beta.Snapshot) {}, 0, beta.StateUnavailable},
		{"unavailable beats member", func(s *beta.Snapshot) { s.ActiveMember = true }, 0, beta.StateUnavailable},
		{"member beats claimed", func(s *beta.Snapshot) { s.ActiveMember = true; s.Claimed = true }, 500, beta.StateAlreadyMember},
		{"claimed beats revoked", func(s *beta.Snapshot) { s.Claimed = true; s.Revoked = true }, 500, beta.StateAlreadyClaimed},
		{"revoked beats expired", func(s *beta.Snapshot) { s.Revoked = true; s.ExpiresAt = &past }, 500, beta.StateRevoked},
		{"expired at its expiry", func(s *beta.Snapshot) { e := now; s.ExpiresAt = &e }, 500, beta.StateExpired},
		{"wrong email beats full", func(s *beta.Snapshot) { s.AllowedEmail = "b@example.com"; s.ClaimCount = 2 }, 500, beta.StateWrongEmail},
		{"email restriction ignores case and spaces", func(s *beta.Snapshot) { s.AllowedEmail = " A@Example.COM " }, 500, beta.StateClaimable},
		{"full", func(s *beta.Snapshot) { s.ClaimCount = 2 }, 500, beta.StateFull},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := open()
			tc.mutate(&s)
			if got := beta.Evaluate(s, tc.credit, now); got != tc.want {
				t.Errorf("Evaluate = %q, want %q", got, tc.want)
			}
		})
	}
}
