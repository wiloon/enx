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
	return &RegistrationStore{db: db}
}

func (s *RegistrationStore) session(ctx context.Context) *gorm.DB {
	return sqlitex.WithoutLoggedValues(s.db).WithContext(ctx)
}

func (s *RegistrationStore) Create(ctx context.Context, attempt account.RegistrationAttempt) error {
	row := schema.RegistrationAttempt(attempt)
	return s.session(ctx).Create(&row).Error
}

// Update holds SQLite's immediate writer transaction across the read and
// transition so concurrent retries see the committed result of the first one.
func (s *RegistrationStore) Update(ctx context.Context, id string, change func(*account.RegistrationAttempt) (bool, error)) error {
	return s.session(ctx).Transaction(func(tx *gorm.DB) error {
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

// InvalidateForDeletion runs before the users row is removed, under the same
// writer lock used for completion, confirmation and redemption.
func (s *RegistrationStore) InvalidateForDeletion(ctx context.Context, userID string) error {
	tx := s.session(ctx)
	if err := tx.Model(&schema.RegistrationConsumption{}).Where("user_id = ?", userID).
		Update("user_id", "").Error; err != nil {
		return err
	}
	subject := tx.Table("users").Select("auth_subject").Where("id = ?", userID)
	return tx.Where("subject = (?) AND subject <> ''", subject).Delete(&schema.RegistrationAttempt{}).Error
}

func (s *RegistrationStore) PurgeExpired(ctx context.Context, now time.Time) error {
	return s.session(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("expires_at <= ?", now.Unix()).Delete(&schema.RegistrationAttempt{}).Error; err != nil {
			return err
		}
		return tx.Where("expires_at <= ?", now.Unix()).Delete(&schema.RegistrationConsumption{}).Error
	})
}

type registrationUsers struct {
	*Users
	callbacks []func()
}

func (u *registrationUsers) Create(ctx context.Context, user account.User) (account.User, error) {
	row, created, callbacks, err := u.insert(ctx, u.db, user)
	if err != nil {
		return account.User{}, err
	}
	if !created {
		return u.insertWinner(ctx, user.AuthSubject)
	}
	u.callbacks = callbacks
	return toUser(row), nil
}

// confirmedAttempt is the one eligibility rule for evidence, shared by the
// preview and the consumption. The evidence is a credential by itself, so db
// must be a session that keeps bound values out of the SQL log.
func confirmedAttempt(db *gorm.DB, evidence string) (schema.RegistrationAttempt, error) {
	var row schema.RegistrationAttempt
	err := db.Where("evidence = ? AND evidence <> '' AND confirmation <> '' AND subject <> ''", evidence).Take(&row).Error
	return row, err
}

// PreviewRegistration loads confirmed evidence with a read, not a transaction.
func (u *Users) PreviewRegistration(ctx context.Context, evidence string) (account.RegistrationAttempt, bool, error) {
	row, err := confirmedAttempt(NewRegistrationStore(u.db).session(ctx), evidence)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return account.RegistrationAttempt{}, false, nil
	}
	if err != nil {
		return account.RegistrationAttempt{}, false, err
	}
	return account.RegistrationAttempt(row), true, nil
}

func (u *Users) ConsumeRegistration(ctx context.Context, evidence string, redeem func(account.RegistrationAttempt, string, account.RegistrationUsers) (string, error)) (string, error) {
	var id string
	var users registrationUsers
	err := NewRegistrationStore(u.db).session(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := confirmedAttempt(tx, evidence)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return account.ErrRegistrationInvalid
		}
		if err != nil {
			return err
		}
		var consumption schema.RegistrationConsumption
		result := tx.Where("attempt_id = ?", row.ID).Find(&consumption)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 0 && consumption.UserID == "" {
			return account.ErrRegistrationInvalid
		}
		users.Users = u.bound(tx)
		id, err = redeem(account.RegistrationAttempt(row), consumption.UserID, &users)
		if err != nil || result.RowsAffected != 0 {
			return err
		}
		return tx.Create(&schema.RegistrationConsumption{AttemptID: row.ID, UserID: id, ExpiresAt: row.ExpiresAt}).Error
	})
	if err != nil {
		return "", err
	}
	for _, callback := range users.callbacks {
		callback()
	}
	return id, nil
}
