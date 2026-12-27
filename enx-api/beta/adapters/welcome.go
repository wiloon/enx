package adapters

import (
	"context"
	"strconv"
	"time"

	"enx-api/beta"
	"enx-api/config"
	"enx-api/email"
	"enx-api/schema"

	"gorm.io/gorm"
)

// WelcomeMailer builds the welcome email and queues it with the membership.
type WelcomeMailer struct {
	delivery    *email.WelcomeDelivery
	baseURL     string
	telegramURL string
}

var _ beta.WelcomeMailer = (*WelcomeMailer)(nil)

// NewWelcomeMailer returns nil while beta.welcome-email-enabled is false.
func NewWelcomeMailer(db *gorm.DB, sender *email.Sender, cfg config.Beta, frontendBaseURL string, now func() time.Time) *WelcomeMailer {
	if !cfg.WelcomeEmailEnabled {
		return nil
	}
	return &WelcomeMailer{
		delivery: email.NewWelcomeDelivery(db, sender, "beta-welcome", now),
		baseURL:  frontendBaseURL, telegramURL: cfg.TelegramGroupURL,
	}
}

func (m *WelcomeMailer) queue(tx *gorm.DB, member schema.BetaMembership, claim beta.Snapshot) error {
	return m.delivery.QueueBetaWelcome(tx, strconv.FormatInt(member.Id, 10), member.UserId, email.BetaWelcome{
		To: claim.AccountEmail, ProgramName: claim.ProgramName, Credits: claim.JoinCredits, JoinCreditsDays: claim.JoinExpiry.Days,
		WelcomeURL: m.baseURL + "/welcome", BetaURL: m.baseURL + "/beta", TelegramURL: m.telegramURL,
	})
}

func (m *WelcomeMailer) SendWelcome(ctx context.Context, membershipID int64) error {
	return m.delivery.Deliver(ctx, strconv.FormatInt(membershipID, 10))
}

// DeliverPending makes one pass over queued welcome email.
func (m *WelcomeMailer) DeliverPending(ctx context.Context) {
	m.delivery.DeliverPending(ctx)
}
