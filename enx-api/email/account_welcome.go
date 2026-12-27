package email

import (
	"context"
	"html"
	"strings"
	"time"

	"enx-api/platform/logger"

	"gorm.io/gorm"
)

// AccountWelcome queues the setup email during provisioning and delivers it after commit.
type AccountWelcome struct {
	delivery *WelcomeDelivery
	setupURL string
}

func NewAccountWelcome(db *gorm.DB, sender *Sender, frontendBaseURL string, now func() time.Time) *AccountWelcome {
	return &AccountWelcome{
		delivery: NewWelcomeDelivery(db, sender, "account-welcome", now),
		setupURL: strings.TrimRight(frontendBaseURL, "/") + "/welcome",
	}
}

// NewUser implements the provisioning hook. The local user ID is the business key.
func (m *AccountWelcome) NewUser(ctx context.Context, tx *gorm.DB, userID, address string) (func(), error) {
	address = strings.TrimSpace(address)
	if address == "" {
		return nil, nil
	}
	cfg := m.delivery.sender.cfg
	err := m.delivery.queue(tx, userID, userID, resendRequest{
		From:    cfg.From,
		To:      []string{address},
		Subject: "Welcome to Catglish",
		HTML:    "<p>Thank you for creating a Catglish account!</p><p><a href=\"" + html.EscapeString(m.setupURL) + "\">Open the setup guide</a> to get started.</p>",
		ReplyTo: cfg.ReplyTo,
	})
	if err != nil {
		return nil, err
	}
	return func() {
		if err := m.delivery.Deliver(ctx, userID); err != nil && ctx.Err() == nil {
			logger.Errorf("❌ account welcome email not sent: %v", err)
		}
	}, nil
}

// DeliverPending recovers queued account welcome emails.
func (m *AccountWelcome) DeliverPending(ctx context.Context) {
	m.delivery.DeliverPending(ctx)
}
