package adapters

import (
	"context"
	"encoding/json"
	"reflect"

	"enx-api/pinnedsentence"
	"enx-api/platform/sqlitex"
	"enx-api/schema"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type Store struct{ db *gorm.DB }

func NewStore(db *gorm.DB) Store {
	return Store{db: db}
}

func (s Store) queries(ctx context.Context) *gorm.DB {
	return sqlitex.WithoutLoggedValues(s.db).WithContext(ctx)
}

func (s Store) Create(ctx context.Context, userID string, input pinnedsentence.Create) (pinnedsentence.Pin, error) {
	anchor, err := json.Marshal(input.Anchor)
	if err != nil {
		return pinnedsentence.Pin{}, err
	}
	row := schema.PinnedSentence{
		ID: uuid.NewString(), UserID: userID, BookKey: input.BookKey,
		RequestID: input.RequestID, Anchor: string(anchor),
	}
	// The application DB uses BEGIN IMMEDIATE, so replay and the book cap
	// are checked against the same state that the insert will update.
	err = s.queries(ctx).Transaction(func(tx *gorm.DB) error {
		// A request can authenticate before deletion acquires the writer lock.
		var writable bool
		if err := tx.Raw(`SELECT EXISTS (SELECT 1 FROM users WHERE id = ?)
			AND NOT EXISTS (SELECT 1 FROM account_deletion_gates WHERE user_id = ?)`, userID, userID).Scan(&writable).Error; err != nil {
			return err
		}
		if !writable {
			return pinnedsentence.ErrAccountUnavailable
		}
		var existing schema.PinnedSentence
		match := tx.Where("user_id = ? AND request_id = ?", userID, input.RequestID).Limit(1).Find(&existing)
		if match.Error != nil {
			return match.Error
		}
		if match.RowsAffected != 0 {
			var previous pinnedsentence.Anchor
			if err := json.Unmarshal([]byte(existing.Anchor), &previous); err != nil {
				return err
			}
			if existing.BookKey != input.BookKey || !reflect.DeepEqual(previous, input.Anchor) {
				return pinnedsentence.ErrRequestConflict
			}
			row = existing
			return nil
		}
		var count int64
		if err := tx.Model(&row).Where("user_id = ? AND book_key = ?", userID, input.BookKey).Count(&count).Error; err != nil {
			return err
		}
		if count >= pinnedsentence.MaxPinsPerBook {
			return pinnedsentence.ErrPinLimit
		}
		return tx.Create(&row).Error
	})
	return pinnedsentence.Pin{ID: row.ID, BookKey: row.BookKey, Anchor: input.Anchor}, err
}

func (s Store) List(ctx context.Context, userID string) ([]pinnedsentence.Pin, error) {
	var rows []schema.PinnedSentence
	if err := s.queries(ctx).Where("user_id = ?", userID).Order("id").Find(&rows).Error; err != nil {
		return nil, err
	}
	pins := make([]pinnedsentence.Pin, 0, len(rows))
	for _, row := range rows {
		pin := pinnedsentence.Pin{ID: row.ID, BookKey: row.BookKey}
		if err := json.Unmarshal([]byte(row.Anchor), &pin.Anchor); err != nil {
			return nil, err
		}
		pins = append(pins, pin)
	}
	return pins, nil
}

func (s Store) Delete(ctx context.Context, userID, id string) error {
	return s.queries(ctx).Where("user_id = ? AND id = ?", userID, id).Delete(&schema.PinnedSentence{}).Error
}
