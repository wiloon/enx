package adapters

import (
	"context"

	"enx-api/account"
	"enx-api/platform/sqlitex"
	"enx-api/schema"

	"gorm.io/gorm"
)

type RegistrationStore struct{ db *gorm.DB }

func NewRegistrationStore(db *gorm.DB) *RegistrationStore {
	return &RegistrationStore{db: sqlitex.WithoutLoggedValues(db)}
}

func (s *RegistrationStore) Create(ctx context.Context, attempt account.RegistrationAttempt) error {
	row := schema.RegistrationAttempt(attempt)
	return s.db.WithContext(ctx).Create(&row).Error
}
