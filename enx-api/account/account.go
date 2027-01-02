// Package account is account deletion, disabling and signing users out
// (ADR-062). One Delete serves both the user's own deletion and the admin's.
//
// The rules live in Service. The users table, the trial grant record, Clerk
// and Stripe come in through the interfaces below, so the rules run in unit
// tests on fakes.
package account

import (
	"context"
	"errors"
	"time"

	"enx-api/billing/eligibility"
)

// Status is a users.status value.
type Status string

const (
	StatusActive Status = "active"
	// StatusDisabled: the admin disabled the account; enx-api rejects its
	// requests with account_disabled and Clerk has banned it.
	StatusDisabled Status = "disabled"
)

// User is what the account rules need to know about a local user.
type User struct {
	ID          string
	AuthSubject string
	Email       string
	Status      Status
	// WeChatTrialIdentityHMAC is supplied at provisioning for the users adapter to persist.
	WeChatTrialIdentityHMAC string `json:"-"`
	// Name, AvatarURL, CreatedAt and LastLoginTime are the profile and
	// timestamps the sign-in path, GET /api/me and the admin tools show.
	Name          string
	AvatarURL     string
	CreatedAt     time.Time
	LastLoginTime time.Time
	// TokensRevokedAt is the durable Unix-second access-token cutoff (ADR-172);
	// nil means no cutoff is active.
	TokensRevokedAt *int64 `json:"-"`
	// RegistrationMethod is the verified method recorded when this account was
	// created. Empty means unset. Later sign-ins do not change it.
	RegistrationMethod string `json:"-"`
}

var (
	ErrUserNotFound = errors.New("account: no such user")
	// ErrNotConfigured: CLERK_SECRET_KEY is not set, so Clerk cannot be
	// told to delete, ban or sign out anyone.
	ErrNotConfigured = errors.New("account: Clerk Backend API is not configured")
	// ErrProtectedAdmin: the account is in ADMIN_AUTH_SUBJECTS, which can
	// be neither disabled nor deleted (ADR-062 Decision 7).
	ErrProtectedAdmin = errors.New("account: an admin account cannot be disabled or deleted")
	// ErrRenewingSubscription: the user has a subscription that will renew;
	// it must be canceled first (ADR-062 Decision 2).
	ErrSubscriptionConflict = errors.New("account: open subscription conflict")
	ErrRenewingSubscription = errors.New("account: cancel the subscription before deleting the account")
	// ErrConfirmationMismatch: the user's own deletion was not confirmed by
	// typing DELETE.
	ErrConfirmationMismatch = errors.New("account: the confirmation word does not match")
)

// Users is the users table and everything stored under a user id.
type Users interface {
	UserByID
	SetStatus(ctx context.Context, userID string, status Status) error
	// DeleteData deletes, in one transaction, the user's row and every row
	// stored under their id, except the ledger: credit_transactions,
	// subscriptions and referrals stay.
	DeleteData(ctx context.Context, userID string) error
}

// TokenRevocationStore persists a per-account access-token issuance cutoff
// (ADR-172). Callers (such as #2077's Logto session revocation) must supply an
// issuer-aligned Unix-second cutoff covering token issuance through completion
// of provider session and refresh-grant revocation, then await the durable
// local commit before reporting success.
type TokenRevocationStore interface {
	// AdvanceTokensRevokedAt atomically raises userID's cutoff to at least
	// cutoffUnix (Unix seconds). Equal or lower values leave the stored cutoff
	// unchanged.
	AdvanceTokensRevokedAt(ctx context.Context, userID string, cutoffUnix int64) error
}

// TrialGrants is the trial grant record (ADR-062 Decision 3), keyed by the
// email HMAC.
type TrialGrants interface {
	// Record notes that the email was granted a trial by userID; a record
	// already there is kept as it is.
	Record(ctx context.Context, emailHMAC, userID string, at time.Time) error
	Delete(ctx context.Context, emailHMAC string) error
}

// ExternalIdentity is the external IdP account API (Clerk or Logto).
type ExternalIdentity interface {
	// DeleteUser deletes the IdP user and with it all their sessions. A
	// user the IdP no longer has counts as deleted.
	DeleteUser(ctx context.Context, authSubject string) error
	// DisableUser signs the user out everywhere and stops them signing in.
	DisableUser(ctx context.Context, authSubject string) error
	EnableUser(ctx context.Context, authSubject string) error
	// RevokeSessions signs the user out on every device.
	RevokeSessions(ctx context.Context, authSubject string) error
}

// ExternalCapabilities reports which lifecycle actions an ExternalIdentity
// supports. Backends that do not implement CapabilityReporter are treated as
// supporting all four actions.
type ExternalCapabilities struct {
	Delete         bool
	Disable        bool
	Enable         bool
	RevokeSessions bool
}

// CapabilityReporter is optionally implemented by an ExternalIdentity whose
// actions are rolled out incrementally.
type CapabilityReporter interface {
	Capabilities() ExternalCapabilities
}

// CutoffSessionRevoker is optionally implemented by an ExternalIdentity whose
// session revocation returns an issuer-aligned Unix-second cutoff for ADR-172
// local token invalidation.
type CutoffSessionRevoker interface {
	RevokeSessionsWithCutoff(ctx context.Context, authSubject string) (int64, error)
}

// Subscriptions answers whether a user's subscription will renew.
type Subscriptions interface {
	Renewing(ctx context.Context, userID string) (bool, error)
}

type DeletionChecker interface {
	Check(context.Context, string) (eligibility.DeletionVerdict, error)
}

// Admins is the ADMIN_AUTH_SUBJECTS allowlist.
type Admins interface {
	Contains(authSubject string) bool
}

// Hasher is the email HMAC; "" means it cannot be computed.
type Hasher interface {
	Of(email string) string
}

// Clock is the service's time source.
type Clock func() time.Time
