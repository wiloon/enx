package beta

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"net/mail"
	"strings"
	"time"
)

// Admin errors. ErrInvalid wraps a message fit for the admin's 400 response.
var (
	ErrNotFound     = errors.New("beta: not found")
	ErrProgramEnded = errors.New("beta: program has ended")
)

// InvalidError is a request the admin must correct; Message is English.
type InvalidError struct{ Message string }

func (e *InvalidError) Error() string { return "beta: invalid: " + e.Message }

// MaxJoinCredits bounds a program's join credits (1 to MaxJoinCredits).
const MaxJoinCredits = 5000

// MaxLinkClaims bounds one link's claim cap (ADR-102 Decision 2).
const MaxLinkClaims = 1000

// End reasons recorded on a membership.
const (
	EndReasonProgramEnded = "program_ended"
	EndReasonRemoved      = "removed"
)

// Program is one closed beta as the admin sees it.
type Program struct {
	ID          int64
	Name        string
	JoinCredits int64
	// JoinExpiry is the join credit expiry mode (ADR-123 Decision 4).
	JoinExpiry JoinExpiry
	CreatedAt  time.Time
	EndedAt    *time.Time
	// EndsAt is the scheduled end; nil for a program created before it existed.
	EndsAt     *time.Time
	ArchivedAt *time.Time
}

// MaxProgramSpan bounds how far ahead a program's end may lie: a loose safety
// bound of 367 days, not the calendar rule the date picker enforces.
const MaxProgramSpan = 367 * 24 * time.Hour

// ValidateExtension checks moving a program's scheduled end to newEnd as of at,
// given the stored row: it must be running (not ended, not past its end), have
// an end date, and the new end must be later and inside MaxProgramSpan.
func ValidateExtension(endedAt, endsAt *time.Time, newEnd, at time.Time) error {
	switch {
	case EffectiveEnd(endedAt, endsAt, at) != nil:
		return ErrProgramEnded
	case endsAt == nil:
		return &InvalidError{Message: "This program has no end date to extend."}
	case !newEnd.After(*endsAt):
		return &InvalidError{Message: "ends_at must be later than the current end."}
	case newEnd.After(at.Add(MaxProgramSpan)):
		return &InvalidError{Message: "ends_at must be at most 367 days ahead."}
	}
	return nil
}

// EffectiveEnd is when the program ended as of at: the stored end, else the
// scheduled end once it has passed, else nil.
func EffectiveEnd(endedAt, endsAt *time.Time, at time.Time) *time.Time {
	if endedAt != nil {
		return endedAt
	}
	if endsAt != nil && !at.Before(*endsAt) {
		return endsAt
	}
	return nil
}

// LinkInput is a new link's validated settings.
type LinkInput struct {
	ProgramID    int64
	Token        string
	MaxClaims    int64
	AllowedEmail string
	ExpiresAt    *time.Time
}

// Link is one invite link as the admin sees it; State is one of active,
// revoked, expired, full or program_ended.
type Link struct {
	ID           int64
	ProgramID    int64
	Token        string
	MaxClaims    int64
	ClaimCount   int64
	AllowedEmail string
	ExpiresAt    *time.Time
	RevokedAt    *time.Time
	CreatedAt    time.Time
	State        string
}

// Member is one membership as the admin sees it.
type Member struct {
	ID             int64
	ProgramID      int64
	UserID         string
	Email          string
	CreditsGranted int64
	StartedAt      time.Time
	EndedAt        *time.Time
	EndReason      string
}

// AdminRepository is the admin's view of the beta tables. Ending and removal
// are idempotent: a record that has already ended keeps its timestamp and
// reason and is returned unchanged. Methods return ErrNotFound for a missing
// program, link or member.
type AdminRepository interface {
	ListPrograms(ctx context.Context) ([]Program, error)
	CreateProgram(ctx context.Context, name string, joinCredits int64, expiry JoinExpiry, endsAt, at time.Time) (Program, error)
	// EndProgram ends the program and its active memberships in one
	// transaction.
	EndProgram(ctx context.Context, id int64, now func() time.Time) (Program, error)
	// ExtendProgram moves a running program's scheduled end later. It rechecks
	// the program inside its transaction and returns an InvalidError or
	// ErrProgramEnded for a refusal, changing nothing.
	ExtendProgram(ctx context.Context, id int64, endsAt time.Time, now func() time.Time) (Program, error)
	// SetProgramArchived changes only the archive timestamp under the writer lock.
	SetProgramArchived(ctx context.Context, id int64, archived bool, now func() time.Time) (Program, error)
	// CreateLink returns ErrProgramEnded under an ended program.
	CreateLink(ctx context.Context, in LinkInput, now func() time.Time) (Link, error)
	ListLinks(ctx context.Context, programID int64, at time.Time) ([]Link, error)
	RevokeLink(ctx context.Context, id int64, now func() time.Time) (Link, error)
	ListMembers(ctx context.Context, programID int64, at time.Time) ([]Member, error)
	RemoveMember(ctx context.Context, id int64, now func() time.Time) (Member, error)
}

// EndedProgram is one program a sweep ended and how many active memberships
// it ended with it.
type EndedProgram struct {
	ProgramID   int64
	Memberships int64
}

// ProgramSweep is what one pass of the program-end job did. Errors holds the
// programs left for the next pass.
type ProgramSweep struct {
	Ended  []EndedProgram
	Errors []error
}

// Admin is the admin operations of ADR-102 Decision 7.
type Admin struct {
	repo AdminRepository
	now  func() time.Time
}

func NewAdmin(repo AdminRepository, now func() time.Time) *Admin {
	return &Admin{repo: repo, now: now}
}

// ListPrograms reports a program past its scheduled end as ended at that
// instant, even before a sweep has stored it.
func (a *Admin) ListPrograms(ctx context.Context) ([]Program, error) {
	ps, err := a.repo.ListPrograms(ctx)
	if err != nil {
		return nil, err
	}
	at := a.now()
	for i := range ps {
		ps[i].EndedAt = EffectiveEnd(ps[i].EndedAt, ps[i].EndsAt, at)
	}
	return ps, nil
}

// DefaultJoinCredits is the amount the admin form prefills: the Pro monthly
// credits when they are a valid join amount, otherwise nil.
func DefaultJoinCredits(pro int64) *int64 {
	if pro < 1 || pro > MaxJoinCredits {
		return nil
	}
	return &pro
}

func (a *Admin) CreateProgram(ctx context.Context, name string, joinCredits int64, expiry JoinExpiry, endsAt time.Time) (Program, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Program{}, &InvalidError{"The program name is required."}
	}
	if joinCredits < 1 || joinCredits > MaxJoinCredits {
		return Program{}, &InvalidError{"join_credits must be a whole number between 1 and 5000."}
	}
	at := a.now()
	if !endsAt.After(at) || endsAt.After(at.Add(MaxProgramSpan)) {
		return Program{}, &InvalidError{"ends_at must be in the future and at most 367 days ahead."}
	}
	return a.repo.CreateProgram(ctx, name, joinCredits, expiry, endsAt, at)
}

func (a *Admin) EndProgram(ctx context.Context, id int64) (Program, error) {
	return a.repo.EndProgram(ctx, id, a.now)
}

// ExtendProgram moves a running program's end to endsAt (ADR-123 Decision 6).
// The rules that depend on the stored row are checked by the repository inside
// its transaction.
func (a *Admin) ExtendProgram(ctx context.Context, id int64, endsAt time.Time) (Program, error) {
	return a.repo.ExtendProgram(ctx, id, endsAt, a.now)
}

// CreateLink validates the settings and stores a link with a fresh token.
func (a *Admin) CreateLink(ctx context.Context, programID, maxClaims int64, allowedEmail string, expiresAt *time.Time) (Link, error) {
	at := a.now()
	if maxClaims < 1 || maxClaims > MaxLinkClaims {
		return Link{}, &InvalidError{"max_claims must be between 1 and 1000."}
	}
	allowedEmail = strings.TrimSpace(allowedEmail)
	if allowedEmail != "" {
		addr, err := mail.ParseAddress(allowedEmail)
		if err != nil || addr.Name != "" || addr.Address != allowedEmail {
			return Link{}, &InvalidError{"allowed_email must be a single valid email address."}
		}
	}
	if expiresAt != nil && !expiresAt.After(at) {
		return Link{}, &InvalidError{"expires_at must be in the future."}
	}
	token, err := newToken()
	if err != nil {
		return Link{}, err
	}
	return a.repo.CreateLink(ctx, LinkInput{
		ProgramID: programID, Token: token, MaxClaims: maxClaims, AllowedEmail: allowedEmail, ExpiresAt: expiresAt,
	}, a.now)
}

func (a *Admin) ListLinks(ctx context.Context, programID int64) ([]Link, error) {
	return a.repo.ListLinks(ctx, programID, a.now())
}

func (a *Admin) RevokeLink(ctx context.Context, id int64) (Link, error) {
	return a.repo.RevokeLink(ctx, id, a.now)
}

func (a *Admin) ListMembers(ctx context.Context, programID int64) ([]Member, error) {
	return a.repo.ListMembers(ctx, programID, a.now())
}

func (a *Admin) RemoveMember(ctx context.Context, id int64) (Member, error) {
	return a.repo.RemoveMember(ctx, id, a.now)
}

// LinkState names a link's state for the admin list.
func LinkState(programEnded bool, revoked bool, expiresAt *time.Time, claimCount, maxClaims int64, at time.Time) string {
	switch {
	case programEnded:
		return "program_ended"
	case revoked:
		return "revoked"
	case expiresAt != nil && !at.Before(*expiresAt):
		return "expired"
	case claimCount >= maxClaims:
		return "full"
	default:
		return "active"
	}
}

// newToken is 24 random bytes (192 bits) in URL-safe base64.
func newToken() (string, error) {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// ValidateArchive permits archiving only an effectively ended program.
func ValidateArchive(endedAt, endsAt *time.Time, at time.Time) error {
	if EffectiveEnd(endedAt, endsAt, at) == nil {
		return &InvalidError{Message: "Only ended beta programs can be archived."}
	}
	return nil
}

func (a *Admin) SetProgramArchived(ctx context.Context, id int64, archived bool) (Program, error) {
	return a.repo.SetProgramArchived(ctx, id, archived, a.now)
}
