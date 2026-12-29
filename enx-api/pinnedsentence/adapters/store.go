package adapters

import (
	"context"
	"encoding/json"

	"enx-api/pinnedsentence"
	"enx-api/platform/sqlitex"
	"enx-api/schema"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type Store struct{ db *gorm.DB }

func NewStore(db *gorm.DB) Store {
	return Store{db: sqlitex.WithoutLoggedValues(db)}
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
	err = s.db.WithContext(ctx).Create(&row).Error
	return pinnedsentence.Pin{ID: row.ID, BookKey: row.BookKey, Anchor: input.Anchor}, err
}

func (s Store) List(ctx context.Context, userID string) ([]pinnedsentence.Pin, error) {
	var rows []schema.PinnedSentence
	if err := s.db.WithContext(ctx).Where("user_id = ?", userID).Order("id").Find(&rows).Error; err != nil {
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
