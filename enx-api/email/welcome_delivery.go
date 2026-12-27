package email

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"enx-api/platform/logger"
	"enx-api/platform/sqlitex"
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
	return sqlitex.WithoutLoggedValues(tx).Clauses(clause.OnConflict{DoNothing: true}).Create(&schema.WelcomeDelivery{
		Key: d.kind + "/" + key, Kind: d.kind, UserID: userID, Payload: payload,
	}).Error
}

// WelcomeAttemptTimeout bounds provider requests. The reservation outlasts
// the request so overlapping passes do not send the same row concurrently.
const WelcomeAttemptTimeout = 5 * time.Second
const welcomeReservation = time.Minute
const welcomeRetryWindow = 24 * time.Hour

func (d *WelcomeDelivery) pending(db *gorm.DB, now time.Time) *gorm.DB {
	return db.Model(&schema.WelcomeDelivery{}).
		Where("kind = ? AND accepted_at IS NULL", d.kind).
		Where("EXISTS (SELECT 1 FROM users WHERE id = welcome_deliveries.user_id)").
		Where("NOT EXISTS (SELECT 1 FROM account_deletion_gates WHERE user_id = welcome_deliveries.user_id)").
		Where("(reserved_until IS NULL OR reserved_until <= ?)", now.UnixMilli()).
		Where("(first_attempt_at IS NULL OR first_attempt_at > ?)", now.Add(-welcomeRetryWindow).UnixMilli())
}

// DeliverPending attempts each eligible event once and continues past individual errors.
func (d *WelcomeDelivery) DeliverPending(ctx context.Context) {
	var keys []string
	if err := d.pending(d.db.WithContext(ctx), d.now()).Pluck("key", &keys).Error; err != nil {
		if ctx.Err() == nil {
			logger.Errorf("❌ welcome email: list pending deliveries: %v", err)
		}
		return
	}
	for _, key := range keys {
		if ctx.Err() != nil {
			return
		}
		if err := d.deliver(ctx, key); err != nil && ctx.Err() == nil {
			logger.Errorf("❌ welcome email not sent: %v", err)
		}
	}
}

// Deliver attempts a queued email identified by its business key.
func (d *WelcomeDelivery) Deliver(ctx context.Context, key string) error {
	return d.deliver(ctx, d.kind+"/"+key)
}

func (d *WelcomeDelivery) deliver(ctx context.Context, key string) error {
	db := d.db.WithContext(ctx)
	var row schema.WelcomeDelivery
	apiKey := d.sender.cfg.APIKey.Reveal()
	// The application opens SQLite with _txlock=immediate. Take the writer
	// lock before reading the clock and checking or replacing the reservation.
	err := db.Transaction(func(tx *gorm.DB) error {
		now := d.now()
		res := d.pending(tx, now).Where("key = ?", key).Find(&row)
		if res.Error != nil || res.RowsAffected == 0 {
			return res.Error
		}
		if apiKey == "" {
			return ErrWelcomeMailNotConfigured
		}
		reservedUntil := now.Add(welcomeReservation).UnixMilli()
		row.ReservedUntil = &reservedUntil
		updates := map[string]any{"reserved_until": reservedUntil}
		if row.FirstAttemptAt == nil {
			var req resendRequest
			if err := json.Unmarshal(row.Payload, &req); err != nil {
				return fmt.Errorf("decode queued welcome email: %w", err)
			}
			if req.From == "" {
				req.From = d.sender.cfg.From
				if req.From == "" {
					return ErrWelcomeMailNotConfigured
				}
				payload, err := json.Marshal(req)
				if err != nil {
					return err
				}
				row.Payload = payload
				updates["payload"] = payload
			}
			firstAttempt := now.UnixMilli()
			updates["first_attempt_at"] = firstAttempt
			row.FirstAttemptAt = &firstAttempt
		}
		return tx.Model(&row).Updates(updates).Error
	})
	if err != nil || row.Key == "" {
		return err
	}
	deadline := time.UnixMilli(min(*row.ReservedUntil, *row.FirstAttemptAt+welcomeRetryWindow.Milliseconds()))
	remaining := deadline.Sub(d.now())
	if remaining <= 0 {
		return nil
	}
	sendCtx, cancel := context.WithTimeout(ctx, min(remaining, WelcomeAttemptTimeout))
	defer cancel()
	if _, err := d.sender.post(sendCtx, apiKey, key, row.Payload); err != nil {
		return err
	}
	return db.Model(&row).Update("accepted_at", d.now().UnixMilli()).Error
}
