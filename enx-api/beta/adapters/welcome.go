package adapters

import (
	"context"

	"enx-api/beta"
	"enx-api/config"
	"enx-api/email"
)

// WelcomeMailer is beta.WelcomeMailer over the Resend sender. It builds the
// absolute, unprefixed links from the frontend base URL (ADR-106).
type WelcomeMailer struct {
	sender      *email.Sender
	baseURL     string
	telegramURL string
}

var _ beta.WelcomeMailer = (*WelcomeMailer)(nil)

// NewWelcomeMailer returns the mailer, or nil while beta.welcome-email-enabled
// is false, so a disabled edition makes no request and logs nothing.
func NewWelcomeMailer(sender *email.Sender, cfg config.Beta, frontendBaseURL string) beta.WelcomeMailer {
	if !cfg.WelcomeEmailEnabled {
		return nil
	}
	return &WelcomeMailer{sender: sender, baseURL: frontendBaseURL, telegramURL: cfg.TelegramGroupURL}
}

// SendWelcome sends the email of w.
func (m *WelcomeMailer) SendWelcome(ctx context.Context, w beta.Welcome) error {
	return m.sender.SendBetaWelcome(ctx, email.BetaWelcome{
		To: w.To, ProgramName: w.ProgramName, Credits: w.Credits, JoinCreditsDays: w.JoinExpiry.Days,
		WelcomeURL: m.baseURL + "/welcome", BetaURL: m.baseURL + "/beta", TelegramURL: m.telegramURL,
	})
}
