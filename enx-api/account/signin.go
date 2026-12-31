package account

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// UserByID finds a user by their local ID.
type UserByID interface {
	// Get returns (User{}, false, nil) for a missing row and
	// (User{}, false, err) for a database error.
	Get(ctx context.Context, id string) (User, bool, error)
}

// UsersByEmail finds users by their exact email: users.email is not unique
// (ADR-015, 2026-10-20 note §4).
type UsersByEmail interface {
	// GetByEmail returns every match in created_at, id order, an empty result
	// for no matches, or a query error.
	GetByEmail(ctx context.Context, email string) ([]User, error)
}

// ErrNoEmail refuses to provision a user whose token carries no email: the
// session token's email claim is missing or broken (ADR-015, 2026-10-20
// note §3).
var ErrNoEmail = errors.New("account: the session token carries no email")

// ErrAccountMissing means ordinary sign-in requires an explicitly registered account.
var ErrAccountMissing = errors.New("account: no account for the authenticated subject")

// ErrSubjectLookup marks a failed account lookup in explicit-only mode.
var ErrSubjectLookup = errors.New("account: subject lookup failed")

// ErrTokenRevoked refuses an access token whose issuance is at or before the
// account's durable revocation cutoff, or whose iat claim is missing or
// malformed while a cutoff is active (ADR-172).
var ErrTokenRevoked = errors.New("account: session token revoked")

// AuthProfile carries verified profile claims, optional token issuance time,
// and in WeChat mode, the trial identity claim.
type AuthProfile struct {
	Email         string
	Name          string
	ImageURL      string
	WeChatUnionID string
	// TokenIssuedAt is the floored Unix-second JWT iat claim when present and
	// valid, or nil when absent or malformed.
	TokenIssuedAt *int64
}

// SignInStore is the users table as the sign-in path sees it.
type SignInStore interface {
	// GetBySubject finds the user of an external auth subject (`sub`).
	GetBySubject(ctx context.Context, authSubject string) (User, bool, error)
	// Create stores u as a new user. When another request has stored the
	// same auth subject first, nothing is written and the winner comes back
	// with created false. Users are told apart by auth subject only: an
	// email another row already has is no conflict.
	Create(ctx context.Context, u User) (stored User, created bool, err error)
	UpdateProfile(ctx context.Context, userID, email, name, avatarURL string, at time.Time) error
	UpdateLastLogin(ctx context.Context, userID string, at time.Time) error
}

// WriteFailureReporter hears about a write the sign-in carried on without.
// err never carries profile values.
type WriteFailureReporter func(userID string, err error)

// SignInService resolves the local user of an external auth subject on every
// authenticated request, provisioning one in legacy mode.
type SignInService struct {
	explicitOnly      bool
	emailOptional     bool
	enforceRevocation bool
	weChatHash        EmailHMAC
	associateWeChat   func(context.Context, string, string) error
	store             SignInStore
	interval          time.Duration
	report            WriteFailureReporter
	now               Clock
}

// NewSignIn returns a SignInService. An existing user's last login time is
// re-written only when it is at least lastLoginInterval old
// (user.last-login-update-interval), since this runs on every request
// (docs/archive/PERF_FIRST_QUERY_LATENCY.md).
func NewSignIn(store SignInStore, lastLoginInterval time.Duration, report WriteFailureReporter, now Clock) *SignInService {
	if report == nil {
		report = func(string, error) {}
	}
	return &SignInService{store: store, interval: lastLoginInterval, report: report, now: now}
}

// WithExplicitOnlyProvisioning requires ordinary sign-in to find an existing account.
func (s *SignInService) WithExplicitOnlyProvisioning() {
	s.explicitOnly = true
}

// WithOptionalEmail enables provisioning for identities that may lack email.
func (s *SignInService) WithOptionalEmail() {
	s.emailOptional = true
}

// WithTokenRevocation enforces per-account access-token cutoffs (ADR-172)
// before any sign-in writes and denies access when the account lookup fails.
func (s *SignInService) WithTokenRevocation() {
	s.enforceRevocation = true
}

func (s *SignInService) WithWeChatTrialIdentity(hash EmailHMAC, associate func(context.Context, string, string) error) {
	s.weChatHash, s.associateWeChat = hash, associate
}

// SignIn returns the user of authSubject, provisioning one on the first
// sign-in in legacy mode. It keeps an existing user's email, name and avatar
// in step with the token (ADR-015, 2026-10-20 note §2) and requires email for new users unless
// optional-email provisioning is enabled. The auth subject is the identity key.
func (s *SignInService) SignIn(ctx context.Context, authSubject string, p AuthProfile) (User, error) {
	if authSubject == "" {
		return User{}, fmt.Errorf("empty auth subject")
	}
	hmac := s.weChatHash.OfWeChatUnionID(p.WeChatUnionID)
	p = p.normalized()
	existing, ok, err := s.store.GetBySubject(ctx, authSubject)
	if err != nil {
		if s.explicitOnly {
			return User{}, fmt.Errorf("%w: %w", ErrSubjectLookup, err)
		}
		if s.enforceRevocation {
			return User{}, err
		}
		// Clerk path: a failed read is treated as a missing row so the insert
		// below either creates the user or hands back the winner.
	} else if ok {
		return s.signInExisting(ctx, existing, p, hmac)
	} else if s.explicitOnly {
		return User{}, ErrAccountMissing
	}

	if p.Email == "" && !s.emailOptional {
		return User{}, ErrNoEmail
	}
	stored, created, err := s.store.Create(ctx, newUser(authSubject, p, s.emailOptional, hmac, s.now()))
	if err != nil {
		return User{}, err
	}
	if !created {
		return s.signInExisting(ctx, stored, p, hmac)
	}
	return stored, nil
}

func (p AuthProfile) normalized() AuthProfile {
	p.Email = strings.TrimSpace(p.Email)
	p.Name = strings.TrimSpace(p.Name)
	p.ImageURL = strings.TrimSpace(p.ImageURL)
	return p
}

func newUser(subject string, p AuthProfile, emailOptional bool, weChatHMAC string, now time.Time) User {
	name := p.Name
	if name == "" {
		if emailOptional {
			runes := []rune(subject)
			name = "user-" + string(runes[:min(8, len(runes))])
		} else if at := strings.Index(p.Email, "@"); at > 0 {
			name = p.Email[:at]
		} else {
			name = p.Email
		}
	}
	return User{
		ID:                      uuid.New().String(),
		AuthSubject:             subject,
		Name:                    name,
		Email:                   p.Email,
		AvatarURL:               p.ImageURL,
		Status:                  StatusActive,
		CreatedAt:               now,
		LastLoginTime:           now,
		WeChatTrialIdentityHMAC: weChatHMAC,
	}
}

func isTokenRevoked(cutoffUnix, tokenIssuedAt *int64) bool {
	if cutoffUnix == nil {
		return false
	}
	if tokenIssuedAt == nil {
		return true
	}
	return *tokenIssuedAt <= *cutoffUnix
}

// signInExisting is what every request of an already provisioned user does:
// enforce any per-account revocation cutoff before syncing the profile, WeChat
// trial association and stale last-login time.
func (s *SignInService) signInExisting(ctx context.Context, u User, p AuthProfile, hmac string) (User, error) {
	if s.enforceRevocation && isTokenRevoked(u.TokensRevokedAt, p.TokenIssuedAt) {
		return User{}, ErrTokenRevoked
	}
	if hmac != "" && u.Status != StatusDisabled {
		if err := s.associateWeChat(ctx, u.ID, hmac); err != nil {
			s.report(u.ID, err)
		}
	}
	u = s.syncProfile(ctx, u, p)
	now := s.now()
	if now.Sub(u.LastLoginTime) >= s.interval {
		// Best effort: a failed write leaves the stored time for the next request.
		if err := s.store.UpdateLastLogin(ctx, u.ID, now); err == nil {
			u.LastLoginTime = now
		}
	}
	return u, nil
}

// syncProfile writes each nonblank claim that differs from u's and returns u
// to match. An empty claim never clears a stored value, and nothing is written
// when nothing differs. A failed write is reported and leaves u as stored: the
// next request compares again.
func (s *SignInService) syncProfile(ctx context.Context, u User, p AuthProfile) User {
	email, name, avatar := u.Email, u.Name, u.AvatarURL
	if p.Email != "" {
		email = p.Email
	}
	if p.Name != "" {
		name = p.Name
	}
	if p.ImageURL != "" {
		avatar = p.ImageURL
	}
	if email == u.Email && name == u.Name && avatar == u.AvatarURL {
		return u
	}
	if err := s.store.UpdateProfile(ctx, u.ID, email, name, avatar, s.now()); err != nil {
		s.report(u.ID, err)
		return u
	}
	u.Email, u.Name, u.AvatarURL = email, name, avatar
	return u
}
