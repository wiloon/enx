package schema

// WeChatTrialIdentity adds the nullable HMAC association to an existing users
// row. Keeping it on that row makes hard deletion remove the association.
type WeChatTrialIdentity struct {
	ID                      string  `gorm:"column:id;primaryKey"`
	WeChatTrialIdentityHMAC *string `gorm:"column:wechat_trial_identity_hmac"`
}

func (WeChatTrialIdentity) TableName() string { return "users" }

// TrialGrant is the trial grant record (ADR-062 Decision 3): one row per
// email that was ever granted the sign-up trial, kept when the account is
// deleted. EmailHmac is HMAC-SHA256 of the normalized email, never the email
// itself; UserId is the local user that got the trial.
type TrialGrant struct {
	EmailHmac string `gorm:"column:email_hmac;primaryKey"`
	UserId    string `gorm:"column:user_id;not null"`
	GrantedAt int64  `gorm:"column:granted_at;not null"` // Unix milliseconds
}

func (TrialGrant) TableName() string {
	return "trial_grants"
}

// WeChatTrialGrant is independent of the legacy email key space. UserID is
// the original local user ID and deliberately has no foreign key to users.
type WeChatTrialGrant struct {
	KeyHMAC   string `gorm:"column:key_hmac;primaryKey;not null"`
	UserID    string `gorm:"column:user_id;not null"`
	GrantedAt int64  `gorm:"column:granted_at;not null"`
}

func (WeChatTrialGrant) TableName() string { return "wechat_trial_grants" }
