package account

import (
	"context"
	"errors"
	"fmt"
	"slices"
)

var ErrRegistrationAccountDisabled = errors.New("registration account disabled")

type RegistrationUsers interface {
	UserByID
	GetBySubject(context.Context, string) (User, bool, error)
	Create(context.Context, User) (User, error)
}

type RegistrationConsumptionStore interface {
	// ConsumeRegistration loads confirmed evidence and commits the account and its consumption together.
	// An empty consumedID means this evidence has never been redeemed.
	ConsumeRegistration(ctx context.Context, evidence string, redeem func(attempt RegistrationAttempt, consumedID string, users RegistrationUsers) (string, error)) (string, error)
}

func (s *Registrations) Redeemer(store RegistrationConsumptionStore, activeProvider string, emailOptional bool, weChatHash EmailHMAC, guard Admission) func(context.Context, string, string) (string, error) {
	return func(ctx context.Context, provider, evidence string) (string, error) {
		if provider != activeProvider {
			return "", ErrRegistrationInvalid
		}
		if err := s.previewAdmission(ctx, store, evidence, activeProvider, guard); err != nil {
			return "", err
		}
		return store.ConsumeRegistration(ctx, evidence, func(attempt RegistrationAttempt, consumedID string, users RegistrationUsers) (string, error) {
			if !s.registrationCurrent(attempt, activeProvider) {
				return "", ErrRegistrationInvalid
			}
			read := guard.Read
			if tx, ok := users.(interface{ GuardReader() GuardReader }); ok && tx.GuardReader() != nil {
				read = tx.GuardReader()
			}
			if err := s.rejectAdmission(ctx, activeProvider, guard, attempt, users, read); err != nil {
				return "", err
			}
			identity := attempt.Identity
			profile := (AuthProfile{Email: identity.Email, Name: identity.Name, ImageURL: identity.AvatarURL}).normalized()
			if profile.Email == "" && !emailOptional {
				return "", ErrNoEmail
			}

			var user User
			var found bool
			var err error
			if consumedID != "" {
				user, found, err = users.Get(ctx, consumedID)
				if err == nil && (!found || user.AuthSubject != identity.Subject) {
					return "", ErrRegistrationInvalid
				}
			} else {
				user, found, err = users.GetBySubject(ctx, identity.Subject)
				if err == nil && !found {
					candidate := newUser(identity.Subject, profile, emailOptional, weChatHash.OfWeChatUnionID(identity.WeChatUnionID), s.now())
					// Only wechat is stored. google, github and email stay reserved until #2647.
					if identity.Method == "wechat" {
						candidate.RegistrationMethod = identity.Method
					}
					user, err = users.Create(ctx, candidate)
				}
			}
			if err != nil {
				return "", err
			}
			if user.Status == StatusDisabled {
				return "", ErrRegistrationAccountDisabled
			}
			return user.ID, nil
		})
	}
}

type admissionLookup interface {
	GetBySubject(context.Context, string) (User, bool, error)
	WeChatTrialIdentityHMAC(context.Context, string) (*string, error)
}

type registrationPreview interface {
	admissionLookup
	PreviewRegistration(context.Context, string) (RegistrationAttempt, bool, error)
}

func (s *Registrations) registrationCurrent(attempt RegistrationAttempt, activeProvider string) bool {
	return s.now().Unix() < attempt.ExpiresAt && attempt.Scope.Provider == activeProvider && slices.Contains(s.apps, attempt.Scope)
}

// previewAdmission reads the confirmed attempt without starting the consumption
// transaction, so a denial does not wait on the writer lock.
func (s *Registrations) previewAdmission(ctx context.Context, store RegistrationConsumptionStore, evidence, activeProvider string, guard Admission) error {
	if guard.Read == nil {
		return nil
	}
	preview, ok := store.(registrationPreview)
	if !ok {
		return fmt.Errorf("%w: registration store cannot preview admission", ErrAdmissionRead)
	}
	attempt, found, err := preview.PreviewRegistration(ctx, evidence)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrAdmissionRead, err)
	}
	if !found {
		return nil
	}
	return s.rejectAdmission(ctx, activeProvider, guard, attempt, preview, guard.Read)
}

func (s *Registrations) rejectAdmission(ctx context.Context, activeProvider string, guard Admission, attempt RegistrationAttempt, users any, read GuardReader) error {
	if read == nil {
		return nil
	}
	if !s.registrationCurrent(attempt, activeProvider) {
		return ErrRegistrationInvalid
	}
	lookup, ok := users.(admissionLookup)
	if !ok {
		return fmt.Errorf("%w: registration store cannot read admission", ErrAdmissionRead)
	}
	user, found, err := lookup.GetBySubject(ctx, attempt.Identity.Subject)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrAdmissionRead, err)
	}
	var stored string
	if found && guard.WeChat {
		hmac, err := lookup.WeChatTrialIdentityHMAC(ctx, user.ID)
		if err != nil {
			return fmt.Errorf("%w: %w", ErrAdmissionRead, err)
		}
		if hmac != nil {
			stored = *hmac
		}
	}
	return registrationDenial(Decide(ctx, guard.WeChat, guard.Hash, read, AdmissionInput{
		Issuer: attempt.Scope.Issuer, Subject: attempt.Identity.Subject,
		UnionID: attempt.Identity.WeChatUnionID, Existing: found, StoredHMAC: stored,
	}))
}

func registrationDenial(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, ErrDeletedSubject):
		return ErrRegistrationInvalid
	case errors.Is(err, ErrIdentityDenied):
		return ErrRegistrationAccountDisabled
	default:
		return err
	}
}
