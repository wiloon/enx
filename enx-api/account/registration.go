package account

import (
	"context"
	"crypto/rand"
	"errors"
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
	ID, Correlation string
	ExpiresAt       int64
	Scope           RegistrationScope
}

type RegistrationStore interface {
	Create(context.Context, RegistrationAttempt) error
}

type Registrations struct {
	store RegistrationStore
	apps  []RegistrationScope
	start map[string]RegistrationHandoff
	now   func() time.Time
}

func NewRegistrations(store RegistrationStore, apps []RegistrationScope, start map[string]RegistrationHandoff, now func() time.Time) *Registrations {
	return &Registrations{store: store, apps: apps, start: start, now: now}
}

func (s *Registrations) Start(ctx context.Context, provider, app string) (RegistrationStart, string, error) {
	handoff := s.start[provider]
	for _, scope := range s.apps {
		if handoff == nil || scope.Provider != provider || scope.App != app || scope.Issuer == "" || scope.Deployment == "" {
			continue
		}
		attempt := RegistrationAttempt{
			ID: rand.Text(), Correlation: rand.Text(), Scope: scope,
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
