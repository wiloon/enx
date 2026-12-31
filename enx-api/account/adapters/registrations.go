package adapters

import (
	"context"
	"errors"
	"time"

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

// Update holds SQLite's immediate writer transaction across the read and
// transition so concurrent retries see the committed result of the first one.
func (s *RegistrationStore) Update(ctx context.Context, id string, change func(*account.RegistrationAttempt) (bool, error)) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row schema.RegistrationAttempt
		if err := tx.Where("id = ?", id).Take(&row).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return account.ErrRegistrationInvalid
			}
			return err
		}
		attempt := account.RegistrationAttempt(row)
		changed, err := change(&attempt)
		if !changed || err != nil {
			return err
		}
		row = schema.RegistrationAttempt(attempt)
		return tx.Model(&row).Select("*").Omit("id").Updates(&row).Error
	})
}

func (s *RegistrationStore) PurgeExpired(ctx context.Context, now time.Time) error {
	return s.db.WithContext(ctx).Where("expires_at <= ?", now.Unix()).Delete(&schema.RegistrationAttempt{}).Error
}
