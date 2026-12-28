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
