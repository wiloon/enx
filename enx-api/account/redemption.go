package account

import (
	"context"
	"errors"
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

func (s *Registrations) Redeemer(store RegistrationConsumptionStore, activeProvider string, emailOptional bool, weChatHash EmailHMAC) func(context.Context, string, string) (string, error) {
	return func(ctx context.Context, provider, evidence string) (string, error) {
		if provider != activeProvider {
			return "", ErrRegistrationInvalid
		}
		return store.ConsumeRegistration(ctx, evidence, func(attempt RegistrationAttempt, consumedID string, users RegistrationUsers) (string, error) {
			now := s.now()
			if now.Unix() >= attempt.ExpiresAt || attempt.Scope.Provider != activeProvider || !slices.Contains(s.apps, attempt.Scope) {
				return "", ErrRegistrationInvalid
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
					candidate := newUser(identity.Subject, profile, emailOptional, weChatHash.OfWeChatUnionID(identity.WeChatUnionID), now)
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
