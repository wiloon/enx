package server

import (
	"time"

	"enx-api/config"
	"enx-api/email"

	"gorm.io/gorm"
)

// NewAccountWelcomeMailer configures provisioning and the background delivery job.
func NewAccountWelcomeMailer(db *gorm.DB, cfg *config.Config, sender *email.Sender, now func() time.Time) *email.AccountWelcome {
	if !cfg.Account.WelcomeEmailEnabled {
		return nil
	}
	return email.NewAccountWelcome(db, sender, cfg.App.FrontendBaseURL, now)
}
