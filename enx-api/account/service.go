package account

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"enx-api/billing/eligibility"
)

// Service holds the account rules.
type Service struct {
	users            Users
	grants           TrialGrants
	clerk            ExternalIdentity
	tokenRevocations TokenRevocationStore
	subs             Subscriptions
	deletion         DeletionChecker
	coordinator      DeletionCoordinator
	admins           Admins
	hasher           Hasher
	now              Clock
}

// NewService builds the service. clerk is nil when CLERK_SECRET_KEY is not
// set: every action then fails with ErrNotConfigured and changes nothing.
func NewService(users Users, grants TrialGrants, clerk ExternalIdentity, subs Subscriptions, admins Admins,
	hasher Hasher, now Clock) *Service {
	return &Service{users: users, grants: grants, clerk: clerk, subs: subs, admins: admins, hasher: hasher, now: now}
}

// WithDeletionChecker selects the cutover deletion check.
func (s *Service) WithDeletionChecker(checker DeletionChecker) *Service {
	s.deletion = checker
	return s
}

// WithTokenRevocationStore selects the durable ADR-172 token cutoff store.
func (s *Service) WithTokenRevocationStore(store TokenRevocationStore) *Service {
	s.tokenRevocations = store
	return s
}

// DeleteOptions are the admin's choices for a deletion.
type DeleteOptions struct {
	// ResetTrial also clears the email's trial grant record, so the email
	// signs up again as a brand-new user (ADR-062 Decision 4). Test
	// accounts only.
	ResetTrial bool
}

// DeleteOwn is the user deleting their own account, confirmed by typing
// DELETE (ADR-036 Decision 8). Only ASCII space, tab, CR and LF are trimmed
// from both ends, the same rule as the UI; strings.TrimSpace would also trim
// U+0085 and U+00A0.
func (s *Service) DeleteOwn(ctx context.Context, userID, confirmation string) error {
	u, err := s.target(ctx, userID, func(c ExternalCapabilities) bool { return c.Delete })
	if err != nil {
		return err
	}
	if strings.Trim(confirmation, " \t\r\n") != "DELETE" {
		return ErrConfirmationMismatch
	}
	return s.delete(ctx, u, DeleteOptions{})
}

// Delete is the admin deleting an account.
func (s *Service) Delete(ctx context.Context, userID string, opts DeleteOptions) error {
	u, err := s.target(ctx, userID, func(c ExternalCapabilities) bool { return c.Delete })
	if err != nil {
		return err
	}
	return s.delete(ctx, u, opts)
}

// delete runs ADR-062 Decision 2's order: the trial grant record first
// (idempotent), then Clerk, then the local data in one transaction. A Clerk
// failure leaves the local data as it was; a failed local delete is retried
// by the admin, Clerk then answering "already gone".
func (s *Service) delete(ctx context.Context, u User, opts DeleteOptions) error {
	if s.admins.Contains(u.AuthSubject) {
		return ErrProtectedAdmin
	}
	if s.coordinator != nil {
		return s.coordinatedDelete(ctx, u, opts)
	}
	if err := s.checkDeletion(ctx, u.ID); err != nil {
		return err
	}
	var err error

	if h := s.hasher.Of(u.Email); h != "" {
		if opts.ResetTrial {
			err = s.grants.Delete(ctx, h)
		} else {
			err = s.grants.Record(ctx, h, u.ID, s.now())
		}
		if err != nil {
			return fmt.Errorf("account: trial grant record: %w", err)
		}
	}

	if err := s.clerk.DeleteUser(ctx, u.AuthSubject); err != nil {
		return fmt.Errorf("account: delete the Clerk user: %w", err)
	}
	if err := s.users.DeleteData(ctx, u.ID); err != nil {
		return fmt.Errorf("account: delete the local data: %w", err)
	}
	return nil
}

// Disable blocks the account: enx-api rejects it at once, and Clerk bans it
// so it is signed out and cannot sign in again. The local status is set
// first, so a failed Clerk call still leaves the account blocked.
func (s *Service) Disable(ctx context.Context, userID string) error {
	u, err := s.target(ctx, userID, func(c ExternalCapabilities) bool { return c.Disable })
	if err != nil {
		return err
	}
	if s.admins.Contains(u.AuthSubject) {
		return ErrProtectedAdmin
	}
	if err := s.users.SetStatus(ctx, u.ID, StatusDisabled); err != nil {
		return err
	}
	if err := s.clerk.DisableUser(ctx, u.AuthSubject); err != nil {
		return fmt.Errorf("account: disabled locally, but the Clerk ban failed: %w", err)
	}
	return nil
}

// Enable lifts a Disable: Clerk unban, then the local status back to active.
func (s *Service) Enable(ctx context.Context, userID string) error {
	u, err := s.target(ctx, userID, func(c ExternalCapabilities) bool { return c.Enable })
	if err != nil {
		return err
	}
	if err := s.clerk.EnableUser(ctx, u.AuthSubject); err != nil {
		return fmt.Errorf("account: Clerk unban: %w", err)
	}
	return s.users.SetStatus(ctx, u.ID, StatusActive)
}

// RevokeSessions signs the user out on every device; the account stays as
// it is and they can sign in again (ADR-062 Decision 6).
func (s *Service) RevokeSessions(ctx context.Context, userID string) error {
	u, err := s.target(ctx, userID, func(c ExternalCapabilities) bool { return c.RevokeSessions })
	if err != nil {
		return err
	}
	if revoker, ok := s.clerk.(CutoffSessionRevoker); ok {
		if s.tokenRevocations == nil {
			return errors.New("account: token revocation store is not configured")
		}
		cutoff, err := revoker.RevokeSessionsWithCutoff(ctx, u.AuthSubject)
		if err != nil {
			return fmt.Errorf("account: revoke sessions: %w", err)
		}
		if cutoff <= 0 {
			return errors.New("account: revoke sessions: invalid cutoff")
		}
		if err := s.tokenRevocations.AdvanceTokensRevokedAt(ctx, u.ID, cutoff); err != nil {
			return fmt.Errorf("account: store token revocation cutoff: %w", err)
		}
		return nil
	}
	if err := s.clerk.RevokeSessions(ctx, u.AuthSubject); err != nil {
		return fmt.Errorf("account: revoke sessions: %w", err)
	}
	return nil
}

func (s *Service) supports(allowed func(ExternalCapabilities) bool) bool {
	if s.clerk == nil {
		return false
	}
	if r, ok := s.clerk.(CapabilityReporter); ok {
		return allowed(r.Capabilities())
	}
	return true
}

// target loads the user an action is for, after checking the external backend
// supports that action.
func (s *Service) target(ctx context.Context, userID string, allowed func(ExternalCapabilities) bool) (User, error) {
	if !s.supports(allowed) {
		return User{}, ErrNotConfigured
	}
	u, ok, err := s.users.Get(ctx, userID)
	if err != nil {
		return User{}, err
	}
	if !ok {
		return User{}, ErrUserNotFound
	}
	return u, nil
}

func (s *Service) checkDeletion(ctx context.Context, userID string) error {
	if s.deletion != nil {
		verdict, checkErr := s.deletion.Check(ctx, userID)
		if checkErr != nil {
			return fmt.Errorf("account: check the subscription: %w", checkErr)
		}
		switch verdict {
		case eligibility.DeletionAllowed:
		case eligibility.DeletionBlockedOpenConflict:
			return ErrSubscriptionConflict
		case eligibility.DeletionBlockedRenewing:
			return ErrRenewingSubscription
		default:
			return fmt.Errorf("account: subscription live state unknown")
		}
	} else {
		renewing, checkErr := s.subs.Renewing(ctx, userID)
		if checkErr != nil {
			return fmt.Errorf("account: check the subscription: %w", checkErr)
		}
		if renewing {
			return ErrRenewingSubscription
		}
	}

	return nil
}
