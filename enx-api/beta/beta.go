// Package beta is the closed-beta domain (ADR-102): invite links, the rules
// that decide whether an account may claim one, and the join credits a claim
// grants. SQL lives in adapters/ and HTTP in httpapi/.
package beta

import (
	"context"
	"strings"
	"time"
)

// State is the outcome of checking an account against an invite link. The
// constants are listed in the order Evaluate decides them.
type State string

const (
	StateNotFound       State = "not_found"
	StateProgramEnded   State = "program_ended"
	StateUnavailable    State = "unavailable"
	StateAlreadyMember  State = "already_member"
	StateAlreadyClaimed State = "already_claimed"
	StateRevoked        State = "revoked"
	StateExpired        State = "expired"
	StateWrongEmail     State = "wrong_email"
	StateFull           State = "full"
	StateClaimable      State = "claimable"
)

// Snapshot is what the rules need to know about one link and one account.
type Snapshot struct {
	// Found is false when the token identifies no link; nothing else is set.
	Found        bool
	ProgramName  string
	ProgramEnded bool
	// JoinCredits is the program's own join amount; zero or less (a row from
	// before the column existed) makes sign-up unavailable.
	JoinCredits int64
	MaxClaims   int64
	ClaimCount  int64
	// AllowedEmail restricts the link to one account email; "" is no
	// restriction.
	AllowedEmail string
	ExpiresAt    *time.Time
	Revoked      bool

	// AccountEmail is the local account email. IdentityKey is its trial
	// identity HMAC; "" when the HMAC key is absent or the email is blank.
	AccountEmail string
	IdentityKey  string
	// ActiveMember: the user is in the program now. Claimed: the user's
	// membership has ended, or a claim record keeps this identity.
	ActiveMember bool
	Claimed      bool
}

// Evaluate applies the claim rules, in order, to s.
func Evaluate(s Snapshot, now time.Time) State {
	switch {
	case !s.Found:
		return StateNotFound
	case s.ProgramEnded:
		return StateProgramEnded
	case s.IdentityKey == "" || strings.TrimSpace(s.AccountEmail) == "" || s.JoinCredits <= 0:
		return StateUnavailable
	case s.ActiveMember:
		return StateAlreadyMember
	case s.Claimed:
		return StateAlreadyClaimed
	case s.Revoked:
		return StateRevoked
	case s.ExpiresAt != nil && !now.Before(*s.ExpiresAt):
		return StateExpired
	case strings.TrimSpace(s.AllowedEmail) != "" &&
		!strings.EqualFold(strings.TrimSpace(s.AllowedEmail), strings.TrimSpace(s.AccountEmail)):
		return StateWrongEmail
	case s.ClaimCount >= s.MaxClaims:
		return StateFull
	}
	return StateClaimable
}

// EvaluateLink applies only the link-level claim rules to s, in the order
// Evaluate meets them: the account fields are ignored, so any account that
// passes the account-level rules gets this state. It is kept apart from
// Evaluate because that function's account cases sit between these ones.
func EvaluateLink(s Snapshot, now time.Time) State {
	switch {
	case !s.Found:
		return StateNotFound
	case s.ProgramEnded:
		return StateProgramEnded
	case s.JoinCredits <= 0:
		return StateUnavailable
	case s.Revoked:
		return StateRevoked
	case s.ExpiresAt != nil && !now.Before(*s.ExpiresAt):
		return StateExpired
	case s.ClaimCount >= s.MaxClaims:
		return StateFull
	}
	return StateClaimable
}

// Membership is a user's place in a program.
type Membership struct {
	ID             int64
	ProgramName    string
	CreditsGranted int64
	StartedAt      time.Time
}

// ClaimResult is the outcome of a claim: Membership is set only when State
// is StateClaimable.
type ClaimResult struct {
	State      State
	Membership Membership
}

// Preview is what the read-only status of a link shows. ProgramName and
// Credits are empty for an unknown link.
type Preview struct {
	State       State
	ProgramName string
	Credits     int64
}

// Repository reads and writes beta data. Claim runs validation and writes in
// one transaction, using Evaluate with now. The grant is the program's join credits.
type Repository interface {
	Snapshot(ctx context.Context, token, userID string) (Snapshot, error)
	// Link reads the link and its program only: the account fields of the
	// Snapshot stay empty.
	Link(ctx context.Context, token string) (Snapshot, error)
	Claim(ctx context.Context, token, userID string, now time.Time) (ClaimResult, error)
}

// Service is the invite-link use cases.
type Service struct {
	repo Repository
	now  func() time.Time
}

// NewService returns a Service granting each program's own join credits.
func NewService(repo Repository, now func() time.Time) *Service {
	return &Service{repo: repo, now: now}
}

// Preview reports the state of token for userID without writing anything.
func (s *Service) Preview(ctx context.Context, token, userID string) (Preview, error) {
	snap, err := s.repo.Snapshot(ctx, token, userID)
	if err != nil {
		return Preview{}, err
	}
	return newPreview(snap, Evaluate(snap, s.now())), nil
}

// PreviewLink reports the link-level state of token for any visitor, signed
// in or not, without writing anything.
func (s *Service) PreviewLink(ctx context.Context, token string) (Preview, error) {
	snap, err := s.repo.Link(ctx, token)
	if err != nil {
		return Preview{}, err
	}
	return newPreview(snap, EvaluateLink(snap, s.now())), nil
}

func newPreview(snap Snapshot, state State) Preview {
	p := Preview{State: state}
	if snap.Found {
		p.ProgramName, p.Credits = snap.ProgramName, snap.JoinCredits
	}
	return p
}

// Claim joins userID to the program of token when the rules allow it.
func (s *Service) Claim(ctx context.Context, token, userID string) (ClaimResult, error) {
	return s.repo.Claim(ctx, token, userID, s.now())
}
