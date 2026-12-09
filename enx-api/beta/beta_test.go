package beta_test

import (
	"context"
	"testing"
	"time"

	"enx-api/beta"
)

var now = time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

func open() beta.Snapshot {
	return beta.Snapshot{Found: true, JoinCredits: 500, MaxClaims: 2, AccountEmail: "a@example.com", IdentityKey: "k"}
}

func TestEvaluateStatesInPrecedenceOrder(t *testing.T) {
	past := now.Add(-time.Second)
	tests := []struct {
		name   string
		mutate func(*beta.Snapshot)
		want   beta.State
	}{
		{"claimable", func(*beta.Snapshot) {}, beta.StateClaimable},
		{"not found beats all", func(s *beta.Snapshot) { *s = beta.Snapshot{ProgramEnded: true} }, beta.StateNotFound},
		{"program ended beats unavailable", func(s *beta.Snapshot) { s.ProgramEnded = true; s.IdentityKey = "" }, beta.StateProgramEnded},
		{"no HMAC", func(s *beta.Snapshot) { s.IdentityKey = "" }, beta.StateUnavailable},
		{"blank email", func(s *beta.Snapshot) { s.AccountEmail = "  " }, beta.StateUnavailable},
		{"no join credits", func(s *beta.Snapshot) { s.JoinCredits = 0 }, beta.StateUnavailable},
		{"unavailable beats member", func(s *beta.Snapshot) { s.ActiveMember = true; s.JoinCredits = 0 }, beta.StateUnavailable},
		{"member beats claimed", func(s *beta.Snapshot) { s.ActiveMember = true; s.Claimed = true }, beta.StateAlreadyMember},
		{"claimed beats revoked", func(s *beta.Snapshot) { s.Claimed = true; s.Revoked = true }, beta.StateAlreadyClaimed},
		{"revoked beats expired", func(s *beta.Snapshot) { s.Revoked = true; s.ExpiresAt = &past }, beta.StateRevoked},
		{"expired at its expiry", func(s *beta.Snapshot) { e := now; s.ExpiresAt = &e }, beta.StateExpired},
		{"wrong email beats full", func(s *beta.Snapshot) { s.AllowedEmail = "b@example.com"; s.ClaimCount = 2 }, beta.StateWrongEmail},
		{"email restriction ignores case and spaces", func(s *beta.Snapshot) { s.AllowedEmail = " A@Example.COM " }, beta.StateClaimable},
		{"full", func(s *beta.Snapshot) { s.ClaimCount = 2 }, beta.StateFull},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := open()
			tc.mutate(&s)
			if got := beta.Evaluate(s, now); got != tc.want {
				t.Errorf("Evaluate = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestEvaluateLinkStatesInPrecedenceOrder(t *testing.T) {
	past := now.Add(-time.Second)
	tests := []struct {
		name   string
		mutate func(*beta.Snapshot)
		want   beta.State
	}{
		{"claimable", func(*beta.Snapshot) {}, beta.StateClaimable},
		{"not found beats program ended", func(s *beta.Snapshot) { *s = beta.Snapshot{ProgramEnded: true} }, beta.StateNotFound},
		{"program ended beats unavailable", func(s *beta.Snapshot) { s.ProgramEnded = true; s.JoinCredits = 0 }, beta.StateProgramEnded},
		{"no join credits", func(s *beta.Snapshot) { s.JoinCredits = 0 }, beta.StateUnavailable},
		{"unavailable beats revoked", func(s *beta.Snapshot) { s.JoinCredits = 0; s.Revoked = true }, beta.StateUnavailable},
		{"revoked beats expired", func(s *beta.Snapshot) { s.Revoked = true; s.ExpiresAt = &past }, beta.StateRevoked},
		{"expired at its expiry", func(s *beta.Snapshot) { e := now; s.ExpiresAt = &e }, beta.StateExpired},
		{"expired beats full", func(s *beta.Snapshot) { s.ExpiresAt = &past; s.ClaimCount = 2 }, beta.StateExpired},
		{"full", func(s *beta.Snapshot) { s.ClaimCount = 2 }, beta.StateFull},
		{"email restriction is not a link-level state", func(s *beta.Snapshot) { s.AllowedEmail = "b@example.com" }, beta.StateClaimable},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := open()
			tc.mutate(&s)
			if got := beta.EvaluateLink(s, now); got != tc.want {
				t.Errorf("EvaluateLink = %q, want %q", got, tc.want)
			}
		})
	}
}

// With a clean account part (no restriction, not a member, not claimed),
// Evaluate and EvaluateLink agree on every link-level case.
func TestEvaluateLinkAgreesWithEvaluateForACleanAccount(t *testing.T) {
	past := now.Add(-time.Second)
	cases := map[string]func(*beta.Snapshot){
		"claimable":       func(*beta.Snapshot) {},
		"not found":       func(s *beta.Snapshot) { *s = beta.Snapshot{} },
		"program ended":   func(s *beta.Snapshot) { s.ProgramEnded = true },
		"unavailable":     func(s *beta.Snapshot) { s.JoinCredits = 0 },
		"revoked":         func(s *beta.Snapshot) { s.Revoked = true },
		"expired":         func(s *beta.Snapshot) { s.ExpiresAt = &past },
		"full":            func(s *beta.Snapshot) { s.ClaimCount = 2 },
		"ended+revoked":   func(s *beta.Snapshot) { s.ProgramEnded = true; s.Revoked = true },
		"revoked+full":    func(s *beta.Snapshot) { s.Revoked = true; s.ClaimCount = 2 },
		"expired+full":    func(s *beta.Snapshot) { s.ExpiresAt = &past; s.ClaimCount = 2 },
		"no credits+full": func(s *beta.Snapshot) { s.JoinCredits = 0; s.ClaimCount = 2 },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			s := open()
			mutate(&s)
			if got, want := beta.EvaluateLink(s, now), beta.Evaluate(s, now); got != want {
				t.Errorf("EvaluateLink = %q, Evaluate = %q", got, want)
			}
		})
	}
}

type linkRepo struct {
	beta.Repository
	snap beta.Snapshot
}

func (r linkRepo) Link(context.Context, string) (beta.Snapshot, error) { return r.snap, nil }

func TestPreviewLinkReportsProgramOnlyWhenFound(t *testing.T) {
	svc := func(s beta.Snapshot) *beta.Service {
		return beta.NewService(linkRepo{snap: s}, func() time.Time { return now })
	}
	s := open()
	s.ProgramName = "Spring"
	got, err := svc(s).PreviewLink(context.Background(), "t")
	if err != nil || got != (beta.Preview{State: beta.StateClaimable, ProgramName: "Spring", Credits: 500}) {
		t.Errorf("found = %+v, %v", got, err)
	}
	got, err = svc(beta.Snapshot{}).PreviewLink(context.Background(), "t")
	if err != nil || got != (beta.Preview{State: beta.StateNotFound}) {
		t.Errorf("missing = %+v, %v", got, err)
	}
}
