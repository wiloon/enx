package schema

import "enx-api/account"

type RegistrationAttempt struct {
	ID                                  string `gorm:"primaryKey"`
	Correlation                         string
	ExpiresAt                           int64                     `gorm:"index"`
	Scope                               account.RegistrationScope `gorm:"embedded"`
	Transaction, Confirmation, Evidence string
	Identity                            account.VerifiedRegistrationIdentity `gorm:"embedded"`
}
