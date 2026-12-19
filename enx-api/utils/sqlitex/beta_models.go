package sqlitex

// BetaProgram is one closed beta (ADR-102): a name and the span it ran.
type BetaProgram struct {
	Id        int64  `gorm:"column:id;primaryKey;autoIncrement"`
	Name      string `gorm:"column:name;not null"`
	CreatedAt int64  `gorm:"column:created_at;not null"` // Unix milliseconds
	EndedAt   *int64 `gorm:"column:ended_at"`            // Unix milliseconds; nil while running
	// JoinCredits is what a claim grants (1-5000), fixed at creation. Rows from
	// before the column existed hold 0 and cannot be claimed.
	JoinCredits int64 `gorm:"column:join_credits;not null;default:0"`
	// EndsAt is the scheduled end (ADR-123), Unix milliseconds. Rows from before
	// the column existed hold nil and are ended by hand only.
	EndsAt *int64 `gorm:"column:ends_at"`
	// ArchivedAt is the admin list-management timestamp in Unix milliseconds.
	ArchivedAt *int64 `gorm:"column:archived_at"`
	// JoinCreditsExpiryDays is the join credit expiry mode (ADR-123 Decision 4),
	// fixed at creation: 0 is "never" (also every row from before the column
	// existed), 1-365 is that many days after the claim.
	JoinCreditsExpiryDays int64 `gorm:"column:join_credits_expiry_days;not null;default:0"`
}

func (BetaProgram) TableName() string { return "beta_programs" }

// BetaInviteLink is one invite link of a program. Token is URL-safe with at
// least 128 random bits; ClaimCount never exceeds MaxClaims (1-1000).
type BetaInviteLink struct {
	Id           int64   `gorm:"column:id;primaryKey;autoIncrement"`
	ProgramId    int64   `gorm:"column:program_id;not null;index"`
	Token        string  `gorm:"column:token;not null;uniqueIndex"`
	MaxClaims    int64   `gorm:"column:max_claims;not null"`
	ClaimCount   int64   `gorm:"column:claim_count;not null;default:0"`
	AllowedEmail *string `gorm:"column:allowed_email"`
	ExpiresAt    *int64  `gorm:"column:expires_at"` // Unix milliseconds
	RevokedAt    *int64  `gorm:"column:revoked_at"` // Unix milliseconds
	CreatedAt    int64   `gorm:"column:created_at;not null"`
}

func (BetaInviteLink) TableName() string { return "beta_invite_links" }

// BetaMembership records a user in a program. EndReason is "program_ended"
// or "removed" once EndedAt is set. One row per (program, user).
type BetaMembership struct {
	Id             int64   `gorm:"column:id;primaryKey;autoIncrement"`
	ProgramId      int64   `gorm:"column:program_id;not null;uniqueIndex:idx_beta_membership_user"`
	UserId         string  `gorm:"column:user_id;not null;uniqueIndex:idx_beta_membership_user"`
	InviteLinkId   int64   `gorm:"column:invite_link_id;not null"`
	CreditsGranted int64   `gorm:"column:credits_granted;not null"`
	StartedAt      int64   `gorm:"column:started_at;not null"`
	EndedAt        *int64  `gorm:"column:ended_at"`
	EndReason      *string `gorm:"column:end_reason"`
}

func (BetaMembership) TableName() string { return "beta_memberships" }

// BetaClaimRecord keeps the trial identity key (an email HMAC) that claimed
// in a program, so deleting an account does not free the identity to claim
// again (ADR-102 Decision 4).
type BetaClaimRecord struct {
	Id           int64  `gorm:"column:id;primaryKey;autoIncrement"`
	ProgramId    int64  `gorm:"column:program_id;not null;uniqueIndex:idx_beta_claim_identity"`
	IdentityHmac string `gorm:"column:identity_hmac;not null;uniqueIndex:idx_beta_claim_identity"`
	CreatedAt    int64  `gorm:"column:created_at;not null"`
}

func (BetaClaimRecord) TableName() string { return "beta_claim_records" }
