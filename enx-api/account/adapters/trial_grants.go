package adapters

import (
	"context"
	"errors"
	"fmt"
	"time"

	"enx-api/schema"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type TrialIdentityKind string

const (
	TrialIdentityEmail  TrialIdentityKind = "email"
	TrialIdentityWeChat TrialIdentityKind = "wechat"
)

type TrialIdentityKey struct {
	Kind TrialIdentityKind
	HMAC string
}

type TrialGrantRecord struct {
	UserID    string
	GrantedAt int64 // Unix milliseconds
}

// TrialGrantRecords stores HMACs supplied by the caller. Email keys use the
// legacy trial_grants table so both interfaces share the same history. WeChat
// keys have their own namespace, and their records survive account deletion.
//
// The callers in #2078 can use Record's insertion result and Lookup's owner
// to decide whether a trial can proceed in their transaction. Reset only
// changes the grant record. Users owns the separate WeChat HMAC association.
type TrialGrantRecords struct {
	db *gorm.DB
}

// NewTrialGrantRecords accepts the caller's transaction for atomic writes
// with credits or account state. The caller owns eligibility and key derivation.
func NewTrialGrantRecords(db *gorm.DB) *TrialGrantRecords {
	return &TrialGrantRecords{db: db}
}

// Record reports whether it inserted a record. All conflicts keep the first
// record's local user ID and grant time.
func (s *TrialGrantRecords) Record(ctx context.Context, key TrialIdentityKey, userID string, at time.Time) (bool, error) {
	table, column, err := trialGrantStorage(key)
	if err != nil {
		return false, err
	}
	result := s.db.WithContext(ctx).Table(table).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: column}}, DoNothing: true,
	}).Create(map[string]any{column: key.HMAC, "user_id": userID, "granted_at": at.UnixMilli()})
	return result.RowsAffected == 1, result.Error
}

// Lookup finds the original grant record for this kind and HMAC.
func (s *TrialGrantRecords) Lookup(ctx context.Context, key TrialIdentityKey) (TrialGrantRecord, bool, error) {
	table, column, err := trialGrantStorage(key)
	if err != nil {
		return TrialGrantRecord{}, false, err
	}
	var record TrialGrantRecord
	err = s.db.WithContext(ctx).Table(table).Where(clause.Eq{Column: column, Value: key.HMAC}).Take(&record).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return TrialGrantRecord{}, false, nil
	}
	return record, err == nil, err
}

// BlocksRewards is true when eligibility cannot be established or the grant belongs to another account.
func (s *TrialGrantRecords) BlocksRewards(ctx context.Context, key TrialIdentityKey, userID string) (bool, error) {
	if key.HMAC == "" {
		return true, nil
	}
	record, found, err := s.Lookup(ctx, key)
	return found && record.UserID != userID, err
}

func trialGrantStorage(key TrialIdentityKey) (table, column string, err error) {
	if key.HMAC == "" {
		return "", "", errors.New("trial identity HMAC is empty")
	}
	switch key.Kind {
	case TrialIdentityEmail:
		return (schema.TrialGrant{}).TableName(), "email_hmac", nil
	case TrialIdentityWeChat:
		return (schema.WeChatTrialGrant{}).TableName(), "key_hmac", nil
	default:
		return "", "", fmt.Errorf("unsupported trial identity kind %q", key.Kind)
	}
}

// Reset removes the grant record for this kind and HMAC only.
func (s *TrialGrantRecords) Reset(ctx context.Context, key TrialIdentityKey) error {
	table, column, err := trialGrantStorage(key)
	if err != nil {
		return err
	}
	return s.db.WithContext(ctx).Table(table).Where(clause.Eq{Column: column, Value: key.HMAC}).Delete(&TrialGrantRecord{}).Error
}
