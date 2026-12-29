package readingposition

import (
	"context"
	"encoding/json"
	"errors"

	"enx-api/platform/sqlitex"
	"enx-api/readinganchor"
	"enx-api/schema"

	"gorm.io/gorm"
)

var errAccountUnavailable = errors.New("reading position account unavailable")

const maxBooksPerAccount = 20

// This sequence gives server recency a total order even when requests land
// in the same millisecond. SQLite serializes the writers that advance it.
const nextRecency = `(SELECT COALESCE(MAX(recency), 0) + 1 FROM reading_positions WHERE user_id = ?)`

type store struct{ db *gorm.DB }

func (s store) query(ctx context.Context) *gorm.DB {
	return sqlitex.WithoutLoggedValues(s.db).WithContext(ctx)
}

type bookPosition struct {
	BookKey string          `json:"bookKey"`
	Anchor  json.RawMessage `json:"anchor"`
}

func (s store) list(ctx context.Context, userID string) ([]bookPosition, error) {
	rows := []schema.ReadingPosition{}
	err := s.query(ctx).Where("user_id = ?", userID).Order("recency DESC").Find(&rows).Error
	positions := make([]bookPosition, 0, len(rows))
	for _, row := range rows {
		positions = append(positions, bookPosition{row.BookKey, json.RawMessage(row.Anchor)})
	}
	return positions, err
}

func (s store) resume(ctx context.Context, userID, key string) (json.RawMessage, error) {
	var row schema.ReadingPosition
	// GORM's Scan replaces the filtered logger with a recorder that expands
	// parameters. Find keeps the filter in place for this RETURNING clause.
	result := s.query(ctx).Raw(`
		UPDATE reading_positions SET recency = `+nextRecency+`
		WHERE user_id = ? AND book_key = ? RETURNING anchor
	`, userID, userID, key).Find(&row)
	if result.RowsAffected == 0 {
		return nil, result.Error
	}
	return json.RawMessage(row.Anchor), result.Error
}

func (s store) save(ctx context.Context, userID, key string, a readinganchor.Anchor) (json.RawMessage, error) {
	encoded, err := json.Marshal(a)
	if err != nil {
		return nil, err
	}
	var stored schema.ReadingPosition
	err = s.query(ctx).Transaction(func(tx *gorm.DB) error {
		// The immediate transaction holds SQLite's writer lock across this
		// check, the upsert and eviction. Account deletion uses the same lock.
		var available bool
		if err := tx.Raw(`
			SELECT EXISTS (SELECT 1 FROM users WHERE id = ?)
				AND NOT EXISTS (SELECT 1 FROM account_deletion_gates WHERE user_id = ?)
		`, userID, userID).Find(&available).Error; err != nil {
			return err
		}
		if !available {
			return errAccountUnavailable
		}

		result := tx.Exec(`
			INSERT INTO reading_positions (user_id, book_key, anchor, occurred_at, recency)
			VALUES (?, ?, ?, ?, `+nextRecency+`)
			ON CONFLICT (user_id, book_key) DO UPDATE SET
				anchor = excluded.anchor, occurred_at = excluded.occurred_at, recency = excluded.recency
			WHERE excluded.occurred_at > reading_positions.occurred_at
		`, userID, key, string(encoded), *a.OccurredAt, userID)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 0 {
			if err := tx.Exec(`
				DELETE FROM reading_positions WHERE user_id = ? AND book_key IN (
					SELECT book_key FROM reading_positions WHERE user_id = ?
					ORDER BY recency DESC LIMIT -1 OFFSET ?
				)
			`, userID, userID, maxBooksPerAccount).Error; err != nil {
				return err
			}
		}
		return tx.Model(&schema.ReadingPosition{}).Select("anchor").
			Where("user_id = ? AND book_key = ?", userID, key).Take(&stored).Error
	})
	return json.RawMessage(stored.Anchor), err
}
