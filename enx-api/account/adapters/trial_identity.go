package adapters

import (
	"context"
	"errors"

	"enx-api/schema"

	"gorm.io/gorm"
)

// WeChatTrialIdentityHMAC returns nil for a missing user or an unset key.
func (u *Users) WeChatTrialIdentityHMAC(ctx context.Context, userID string) (*string, error) {
	var row schema.WeChatTrialIdentity
	err := u.db.WithContext(ctx).Select("wechat_trial_identity_hmac").Take(&row, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	return row.WeChatTrialIdentityHMAC, err
}

// SetWeChatTrialIdentityHMAC associates a precomputed HMAC with a local user.
// Pass nil to clear it. NewUsers(tx) keeps this write in a caller's transaction.
func (u *Users) SetWeChatTrialIdentityHMAC(ctx context.Context, userID string, hmac *string) error {
	if hmac != nil && *hmac == "" {
		return errors.New("WeChat trial identity HMAC is empty")
	}
	res := u.db.WithContext(ctx).Model(&schema.WeChatTrialIdentity{}).
		Where("id = ?", userID).UpdateColumn("wechat_trial_identity_hmac", hmac)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

// AssociateWeChatTrialIdentity fills a missing association while the account
// is active. The write rechecks both conditions under SQLite's writer lock.
func (u *Users) AssociateWeChatTrialIdentity(ctx context.Context, userID, hmac string) error {
	existing, err := u.WeChatTrialIdentityHMAC(ctx, userID)
	if err != nil || existing != nil {
		return err
	}
	return u.db.WithContext(ctx).Model(&schema.WeChatTrialIdentity{}).
		Where("id = ? AND wechat_trial_identity_hmac IS NULL", userID).
		Where("NOT EXISTS (SELECT 1 FROM account_deletion_gates WHERE user_id = ?)", userID).
		UpdateColumn("wechat_trial_identity_hmac", hmac).Error
}

// TrialKey selects the identity for this deployment, using the persisted
// association as the only source in WeChat mode.
func (u *Users) TrialKey(ctx context.Context, userID string, wechat bool, emailHMAC string) (TrialIdentityKey, error) {
	if !wechat {
		return TrialIdentityKey{Kind: TrialIdentityEmail, HMAC: emailHMAC}, nil
	}
	hmac, err := u.WeChatTrialIdentityHMAC(ctx, userID)
	key := TrialIdentityKey{Kind: TrialIdentityWeChat}
	if hmac != nil {
		key.HMAC = *hmac
	}
	return key, err
}
