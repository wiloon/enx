package email

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"enx-api/schema"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// WelcomeDelivery guards delivery of one kind of welcome email.
type WelcomeDelivery struct {
	db     *gorm.DB
	sender *Sender
	kind   string
	now    func() time.Time
}

func NewWelcomeDelivery(db *gorm.DB, sender *Sender, kind string, now func() time.Time) *WelcomeDelivery {
	return &WelcomeDelivery{db: db, sender: sender, kind: kind, now: now}
}

func (d *WelcomeDelivery) queue(tx *gorm.DB, key, userID string, req resendRequest) error {
	payload, err := json.Marshal(req)
	if err != nil {
		return err
	}
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&schema.WelcomeDelivery{
		Key: d.kind + "/" + key, Kind: d.kind, UserID: userID, Payload: payload,
	}).Error
}

// Deliver attempts a queued email identified by its business key.
func (d *WelcomeDelivery) Deliver(ctx context.Context, key string) error {
	key = d.kind + "/" + key
	db := d.db.WithContext(ctx)
	var row schema.WelcomeDelivery
	apiKey := d.sender.cfg.APIKey.Reveal()
	err := db.Transaction(func(tx *gorm.DB) error {
		res := tx.Where("key = ? AND first_attempt_at IS NULL", key).Find(&row)
		if res.Error != nil || res.RowsAffected == 0 {
			return res.Error
		}
		var req resendRequest
		if err := json.Unmarshal(row.Payload, &req); err != nil {
			return fmt.Errorf("decode queued welcome email: %w", err)
		}
		if apiKey == "" || req.From == "" {
			return ErrWelcomeMailNotConfigured
		}
		return tx.Model(&row).Update("first_attempt_at", d.now().UnixMilli()).Error
	})
	if err != nil || row.Key == "" {
		return err
	}
	if _, err := d.sender.post(ctx, apiKey, key, row.Payload); err != nil {
		return err
	}
	return db.Model(&row).Update("accepted_at", d.now().UnixMilli()).Error
}
