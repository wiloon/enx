package billing

import (
	"context"
	"time"

	"enx-api/account/adapters"
	"enx-api/billing/credit"
	"enx-api/platform/logger"

	"gorm.io/gorm"
)

// TrialGrant is the new-user hook that gives every new account the sign-up
// trial (ADR-048 Decision 3), once per trial identity. An Amount
// of 0 is the "trials off" switch.
type TrialGrant struct {
	Amount int64
	TTL    time.Duration
	// EmailHMAC is account.EmailHMAC.Of: "" when the email is blank or no
	// key is configured, and then no trial is granted.
	EmailHMAC func(email string) string
	WeChat    bool
	// Observe, when set, is called once per grant actually made and
	// committed (the enx_trial_grants_total metric).
	Observe func()
}

// NewUser grants the trial inside tx, the transaction that creates the user.
// It returns Observe as the after-commit callback only for a grant it made.
func (g TrialGrant) NewUser(ctx context.Context, tx *gorm.DB, userID, email string) (func(), error) {
	identity, err := adapters.NewUsers(tx).TrialKey(ctx, userID, g.WeChat, g.EmailHMAC(email))
	if err != nil {
		return nil, err
	}
	if identity.HMAC == "" && g.Amount > 0 {
		logger.Warnf("trial: not granted to user %s: no trial identity key", userID)
	}
	granted, err := credit.GrantIdentityTrialTx(tx.WithContext(ctx), userID, identity, g.Amount, g.TTL)
	if err != nil {
		return nil, err
	}
	if !granted || g.Observe == nil {
		return nil, nil
	}
	return g.Observe, nil
}
