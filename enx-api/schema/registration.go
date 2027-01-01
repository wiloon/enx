package schema

import "enx-api/account"

type RegistrationAttempt struct {
	ID                        string `gorm:"primaryKey"`
	Correlation               string
	ExpiresAt                 int64                     `gorm:"index"`
	Scope                     account.RegistrationScope `gorm:"embedded"`
	Transaction, Confirmation string
	Evidence                  string                               `gorm:"uniqueIndex:idx_registration_evidence,where:evidence <> ''"`
	Identity                  account.VerifiedRegistrationIdentity `gorm:"embedded"`
	ReturnTo                  string
	// Keep the column prefix for existing Logto attempts across deployments.
	OAuth account.OAuthRegistrationTransaction `gorm:"embedded;embeddedPrefix:logto_"`
}

// RegistrationConsumption stays independent of the account and attempt until expiry.
type RegistrationConsumption struct {
	AttemptID string `gorm:"primaryKey"`
	UserID    string `gorm:"index"`
	ExpiresAt int64  `gorm:"index"`
}
