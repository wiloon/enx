package email

import (
	"context"
	"fmt"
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
		HTML:    accountWelcomeHTML(m.setupURL, cfg.ReplyTo),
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

func accountWelcomeHTML(setupURL, replyTo string) string {
	feedback := "send feedback from the Catglish website or browser extension."
	if replyTo != "" {
		feedback = "just reply to this email. You can also " + feedback
	}
	// Use an email-safe sRGB shade of the Catglish brand teal for the setup link.
	return fmt.Sprintf(`<div style="max-width:560px;margin:0 auto;padding:24px;font:16px/1.5 Arial,sans-serif">
<p>Hi there,</p>
<p>Thanks for signing up for Catglish!</p>
<p>Catglish helps you read English articles and websites. Click a word once to look it up. If you get stuck on a sentence, get help in the side panel and keep reading on the same page.</p>
<p>You can currently get explanations in English or Simplified Chinese. For a sentence, you can get a simpler English version or a Simplified Chinese translation.</p>
<p>To get started, set up the extension and open a supported English article you’d like to read. Click the Catglish icon in your toolbar, choose <strong>Read with Catglish</strong>, and then click a word you’re curious about.</p>
<p><a href="%s" style="display:inline-block;padding:12px 20px;border-radius:6px;background-color:#007780;color:#fff;font-weight:bold;text-decoration:none">Set up Catglish</a></p>
<p>Catglish is still in beta, and we’d love to hear how it works for you. If you run into a problem or would like support for another language, %s</p>
<p>Happy reading,<br>The Catglish team</p>
</div>`, html.EscapeString(setupURL), feedback)
}

// DeliverPending recovers queued account welcome emails.
func (m *AccountWelcome) DeliverPending(ctx context.Context) {
	m.delivery.DeliverPending(ctx)
}
