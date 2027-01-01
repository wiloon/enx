package account

import (
	"context"
	"crypto/subtle"
	"errors"
	"strings"
	"time"
)

var ErrRegistrationProviderUnavailable = errors.New("registration provider unavailable")

const registrationTTL = 10 * time.Minute

type RegistrationScope struct {
	Provider, Issuer, App, Deployment string
}

type RegistrationStart struct {
	Scope                RegistrationScope
	Attempt, Correlation string
	ExpiresAt            int64
}

// RegistrationHandoff starts the provider flow using ENX's attempt correlation.
type RegistrationHandoff func(context.Context, RegistrationStart) (string, error)

type RegistrationAttempt struct {
	ID, Correlation                     string
	ExpiresAt                           int64
	Scope                               RegistrationScope
	Transaction, Confirmation, Evidence string
	Identity                            VerifiedRegistrationIdentity
	ReturnTo                            string
	OAuth                               OAuthRegistrationTransaction
}

type RegistrationStore interface {
	Create(context.Context, RegistrationAttempt) error
	Update(context.Context, string, func(*RegistrationAttempt) (bool, error)) error
}

type Registrations struct {
	store    RegistrationStore
	apps     []RegistrationScope
	start    map[string]RegistrationHandoff
	now      func() time.Time
	newToken func() string
}

func NewRegistrations(store RegistrationStore, apps []RegistrationScope, start map[string]RegistrationHandoff, now func() time.Time, newToken func() string) *Registrations {
	return &Registrations{store: store, apps: apps, start: start, now: now, newToken: newToken}
}

func (s *Registrations) Start(ctx context.Context, provider, app, returnTo string) (RegistrationStart, string, error) {
	handoff := s.start[provider]
	for _, scope := range s.apps {
		if handoff == nil || scope.Provider != provider || scope.App != app || scope.Issuer == "" || scope.Deployment == "" {
			continue
		}
		attempt := RegistrationAttempt{
			ID: s.newToken(), Correlation: s.newToken(), Scope: scope, ReturnTo: returnTo,
			ExpiresAt: s.now().Add(registrationTTL).Unix(),
		}
		if err := s.store.Create(ctx, attempt); err != nil {
			return RegistrationStart{}, "", err
		}
		start := RegistrationStart{scope, attempt.ID, attempt.Correlation, attempt.ExpiresAt}
		value, err := handoff(ctx, start)
		return start, value, err
	}
	return RegistrationStart{}, "", ErrRegistrationProviderUnavailable
}

// RegistrationBinding identifies one provider transaction in ENX's registration scope.
type RegistrationBinding struct {
	Attempt, Correlation, Transaction string
	Scope                             RegistrationScope
}

// VerifiedRegistrationIdentity contains only claims the adapter verified for the bound transaction.
type VerifiedRegistrationIdentity struct {
	Subject, Email, WeChatUnionID, Name, AvatarURL, Method string
}

type RegistrationCredential struct {
	Value     string
	ExpiresAt int64
}

var ErrRegistrationInvalid = errors.New("registration attempt invalid")

// OAuthRegistrationTransaction is the server-side OAuth state for one attempt.
type OAuthRegistrationTransaction struct {
	State, Nonce, Verifier, ClientID, Resource, RedirectURI, Scope string
}

func (s *Registrations) PrepareOAuth(ctx context.Context, binding RegistrationBinding, flow OAuthRegistrationTransaction) error {
	return s.update(ctx, binding.Attempt, func(a *RegistrationAttempt) (bool, error) {
		if !a.matches(binding) || flow.State != binding.Transaction || a.OAuth.State != "" || a.Transaction != "" {
			return false, ErrRegistrationInvalid
		}
		a.OAuth = flow
		return true, nil
	})
}

// OAuthReturn reads a bound attempt for the original browser before exchange or delivery.
func (s *Registrations) OAuthReturn(ctx context.Context, id, correlation string, scope RegistrationScope) (RegistrationAttempt, error) {
	var result RegistrationAttempt
	err := s.update(ctx, id, func(a *RegistrationAttempt) (bool, error) {
		binding := RegistrationBinding{Attempt: id, Correlation: correlation, Transaction: a.OAuth.State, Scope: scope}
		if !a.matches(binding) || a.Transaction != binding.Transaction {
			return false, ErrRegistrationInvalid
		}
		result = *a
		return false, nil
	})
	return result, err
}

// Bind records which provider transaction may complete the attempt.
func (s *Registrations) Bind(ctx context.Context, binding RegistrationBinding) error {
	return s.update(ctx, binding.Attempt, func(a *RegistrationAttempt) (bool, error) {
		if !a.matches(binding) || (a.Transaction != "" && a.Transaction != binding.Transaction) {
			return false, ErrRegistrationInvalid
		}
		if a.Transaction == binding.Transaction {
			return false, nil
		}
		a.Transaction = binding.Transaction
		return true, nil
	})
}

// Complete releases a confirmation credential to the trusted adapter for its
// verified return handoff. The adapter must supply verified transaction data.
func (s *Registrations) Complete(ctx context.Context, binding RegistrationBinding, identity VerifiedRegistrationIdentity) (RegistrationCredential, error) {
	var result RegistrationCredential
	err := s.update(ctx, binding.Attempt, func(a *RegistrationAttempt) (bool, error) {
		if !a.matches(binding) || a.Transaction != binding.Transaction || strings.TrimSpace(identity.Subject) == "" {
			return false, ErrRegistrationInvalid
		}
		if a.Confirmation != "" {
			if a.Identity != identity {
				return false, ErrRegistrationInvalid
			}
			result = RegistrationCredential{a.Confirmation, a.ExpiresAt}
			return false, nil
		}
		a.Identity, a.Confirmation = identity, s.newToken()
		result = RegistrationCredential{a.Confirmation, a.ExpiresAt}
		return true, nil
	})
	if err != nil {
		return RegistrationCredential{}, err
	}
	return result, nil
}

// Confirm records consent and returns the evidence originally issued for this attempt.
func (s *Registrations) Confirm(ctx context.Context, id, confirmation string) (RegistrationCredential, error) {
	var result RegistrationCredential
	err := s.update(ctx, id, func(a *RegistrationAttempt) (bool, error) {
		if a.Confirmation == "" || subtle.ConstantTimeCompare([]byte(a.Confirmation), []byte(confirmation)) != 1 {
			return false, ErrRegistrationInvalid
		}
		changed := a.Evidence == ""
		if changed {
			a.Evidence = s.newToken()
		}
		result = RegistrationCredential{a.Evidence, a.ExpiresAt}
		return changed, nil
	})
	if err != nil {
		return RegistrationCredential{}, err
	}
	return result, nil
}

func (a *RegistrationAttempt) matches(b RegistrationBinding) bool {
	return strings.TrimSpace(b.Transaction) != "" && a.Correlation == b.Correlation && a.Scope == b.Scope
}

func (s *Registrations) update(ctx context.Context, id string, change func(*RegistrationAttempt) (bool, error)) error {
	return s.store.Update(ctx, id, func(a *RegistrationAttempt) (bool, error) {
		if s.now().Unix() >= a.ExpiresAt {
			return false, ErrRegistrationInvalid
		}
		return change(a)
	})
}
