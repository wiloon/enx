package server

import (
	"crypto/rand"
	"time"

	"enx-api/account"
	accountadapters "enx-api/account/adapters"
	"enx-api/config"

	"gorm.io/gorm"
)

func newRegistrations(db *gorm.DB, cfg *config.Config, adapters map[string]account.RegistrationHandoff, now func() time.Time) *account.Registrations {
	apps := make([]account.RegistrationScope, 0, len(cfg.Account.RegistrationApps))
	for _, app := range cfg.Account.RegistrationApps {
		apps = append(apps, account.RegistrationScope(app))
	}
	return account.NewRegistrations(accountadapters.NewRegistrationStore(db), apps, adapters, now, rand.Text)
}
