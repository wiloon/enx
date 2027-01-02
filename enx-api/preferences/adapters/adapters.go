// Package adapters backs preferences.Store with the user_preferences table.
package adapters

import (
	"context"
	"encoding/json"
	"time"

	"enx-api/platform/logger"
	"enx-api/preferences"
	sqlitex "enx-api/schema"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Table stores preferences as rows of (user_id, key, JSON value).
type Table struct{ db *gorm.DB }

// NewTable returns a Table that reads and writes db.
func NewTable(db *gorm.DB) Table { return Table{db: db} }

var _ preferences.Store = Table{}

// Load returns userID's explicit values, decoded from JSON. A row that is not
// valid JSON is skipped (treated as unset) rather than failing the whole
// read. Whether a value suits its key is the domain's call, not this one's.
func (t Table) Load(ctx context.Context, userID string) (map[preferences.Key]any, error) {
	var rows []sqlitex.UserPreference
	if err := t.db.WithContext(ctx).Where("user_id = ?", userID).Find(&rows).Error; err != nil {
		return nil, err
	}
	values := make(map[preferences.Key]any, len(rows))
	for _, row := range rows {
		if v, ok := decodeRow(row); ok {
			values[preferences.Key(row.Key)] = v
		}
	}
	return values, nil
}

// decodeRow decodes a row's JSON value; a row that is not JSON is warned about
// and reads as unset.
func decodeRow(row sqlitex.UserPreference) (any, bool) {
	var v any
	if err := json.Unmarshal([]byte(row.Value), &v); err != nil {
		logger.Warnf("preferences: ignoring a value that is not JSON for %s (user %s): %v", row.Key, row.UserId, err)
		return nil, false
	}
	return v, true
}

// LoadKey returns one explicit value, read with a filter on the key. A row that
// is not valid JSON reads as unset, as in Load.
func (t Table) LoadKey(ctx context.Context, userID string, key preferences.Key) (any, bool, error) {
	var rows []sqlitex.UserPreference
	if err := t.db.WithContext(ctx).Where("user_id = ? AND key = ?", userID, string(key)).Limit(1).Find(&rows).Error; err != nil {
		return nil, false, err
	}
	if len(rows) == 0 {
		return nil, false, nil
	}
	v, ok := decodeRow(rows[0])
	return v, ok, nil
}

// Save upserts one explicit value.
func (t Table) Save(ctx context.Context, userID string, key preferences.Key, value any) error {
	return t.insert(ctx, userID, key, value, clause.OnConflict{
		Columns:   []clause.Column{{Name: "user_id"}, {Name: "key"}},
		DoUpdates: clause.AssignmentColumns([]string{"value", "updated_at"}),
	})
}

// SaveIfAbsent inserts one explicit value unless the user already has a row
// for the key.
func (t Table) SaveIfAbsent(ctx context.Context, userID string, key preferences.Key, value any) error {
	return t.insert(ctx, userID, key, value, clause.OnConflict{DoNothing: true})
}

func (t Table) insert(ctx context.Context, userID string, key preferences.Key, value any, onConflict clause.OnConflict) error {
	encoded, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return t.db.WithContext(ctx).Clauses(onConflict).Create(&sqlitex.UserPreference{
		UserId:    userID,
		Key:       string(key),
		Value:     string(encoded),
		UpdatedAt: time.Now().UnixMilli(),
	}).Error
}

// Clear deletes an explicit value, returning the key to its default. Clearing
// a key that has no row is not an error.
func (t Table) Clear(ctx context.Context, userID string, key preferences.Key) error {
	return t.db.WithContext(ctx).
		Where("user_id = ? AND key = ?", userID, string(key)).
		Delete(&sqlitex.UserPreference{}).Error
}
