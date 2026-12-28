// Package adapters binds the referral domain to the credit ledger and
// Stripe.
package adapters

import (
	"context"
	"errors"
	"time"

	acctadapters "enx-api/account/adapters"
	"enx-api/billing/credit"
	billingstripe "enx-api/billing/stripe"
	"enx-api/referral"

	stripeSDK "github.com/stripe/stripe-go/v86"
)

// Ledger is referral.CreditGranter over the credit ledger. TrialKey resolves
// the identity for a missed trial. EmailHMAC serves legacy email callers.
type Ledger struct {
	Credit    *credit.Ledger
	EmailHMAC func(ctx context.Context, userID string) (string, error)
	TrialKey  func(ctx context.Context, userID string) (acctadapters.TrialIdentityKey, error)
}

var _ referral.CreditGranter = Ledger{}

func (l Ledger) GrantInviteeBonus(ctx context.Context, inviteeID string, b referral.Bonus) (time.Time, error) {
	var key acctadapters.TrialIdentityKey
	var err error
	if l.TrialKey != nil {
		key, err = l.TrialKey(ctx, inviteeID)
	} else {
		key.HMAC, err = l.EmailHMAC(ctx, inviteeID)
		key.Kind = acctadapters.TrialIdentityEmail
	}
	if err != nil {
		return time.Time{}, err
	}
	return l.Credit.GrantReferralBonus(ctx, inviteeID, credit.ReferralBonus{
		Amount:      b.Amount,
		ExpiresAt:   b.ExpiresAt,
		TrialAmount: b.TrialAmount,
		TrialTTL:    b.TrialTTL,
		TrialKey:    key,
	})
}

func (l Ledger) GrantReferrerReward(ctx context.Context, referrerID string, amount int64, key string) error {
	err := l.Credit.GrantReferralReward(ctx, referrerID, amount, key)
	if errors.Is(err, credit.ErrNoUser) {
		return referral.ErrReferrerDeleted
	}
	return err
}

// Stripe is referral.PaymentChecker over the Stripe API.
type Stripe struct {
	Client *stripeSDK.Client
}

var _ referral.PaymentChecker = Stripe{}

func (s Stripe) InvoicePaymentIntent(ctx context.Context, invoiceID string) (string, error) {
	return billingstripe.InvoicePaymentIntent(ctx, s.Client, invoiceID)
}

func (s Stripe) Charge(ctx context.Context, paymentIntentID string) (referral.ChargeState, error) {
	refunded, disputed, err := billingstripe.PaymentRefundedOrDisputed(ctx, s.Client, paymentIntentID)
	return referral.ChargeState{Refunded: refunded, Disputed: disputed}, err
}

func (l Ledger) RewardGranted(ctx context.Context, key string) (bool, error) {
	return l.Credit.RewardGranted(ctx, key)
}
