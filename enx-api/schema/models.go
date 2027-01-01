package schema

import "time"

// Define models for AutoMigrate
// These are minimal struct definitions for table creation
type User struct {
	Id          string `gorm:"column:id;primaryKey"`
	AuthSubject string `gorm:"column:auth_subject;uniqueIndex:idx_users_auth_subject"`
	// Profile attributes, not identity keys: neither is unique (ADR-015,
	// 2026-10-20 note §4). A user is its external auth subject (`sub`).
	Name                string    `gorm:"column:name"`
	Email               string    `gorm:"column:email"`
	Password            string    `gorm:"column:password"`
	Status              string    `gorm:"column:status;default:pending"`
	VerificationToken   string    `gorm:"column:verification_token"`
	TokenExpiresAt      time.Time `gorm:"column:token_expires_at"`
	ResetToken          string    `gorm:"column:reset_token"`
	ResetTokenExpiresAt time.Time `gorm:"column:reset_token_expires_at"`
	CreatedAt           time.Time `gorm:"column:created_at"`
	UpdatedAt           time.Time `gorm:"column:updated_at"`
	LastLoginTime       time.Time `gorm:"column:last_login_time"`
	AvatarUrl           string    `gorm:"column:avatar_url"`
	// TokensRevokedAt is the durable Unix-second access-token cutoff for Logto
	// (ADR-172): tokens with iat <= TokensRevokedAt are rejected. NULL means no
	// cutoff is active.
	TokensRevokedAt *int64 `gorm:"column:tokens_revoked_at"`
	// RegistrationMethod is the verified method of the registration that created
	// this account (ADR-176). NULL when that transaction supplied none. Existing
	// rows stay NULL: there is no default and no backfill.
	RegistrationMethod *string `gorm:"column:registration_method"`
}

type Word struct {
	Id string `gorm:"column:id;primaryKey"`
	// COLLATE NOCASE, unique (ADR-043): one row per word whatever its case,
	// the same rule as ECDICT's stardict.word. "english = ?" is therefore
	// case-insensitive and served by idx_words_english.
	English       string  `gorm:"column:english;type:TEXT COLLATE NOCASE;not null;uniqueIndex:idx_words_english"`
	Chinese       *string `gorm:"column:chinese"`
	Pronunciation *string `gorm:"column:pronunciation"`
	CreatedAt     int64   `gorm:"column:created_at;not null"`
	UpdatedAt     int64   `gorm:"column:updated_at;not null"`
	DeletedAt     *int64  `gorm:"column:deleted_at;index:idx_words_deleted_at"`
	LoadCount     int     `gorm:"column:load_count;default:0"`
	// Where the definition first came from: "ecdict" or "ai" (ADR-045). It
	// does not change when an admin edits the row; that is AdminEditedAt.
	Source string `gorm:"column:source;not null;default:ecdict"`
	// Unix milliseconds of the last admin edit; NULL when no admin has
	// changed the row. An AI row is hidden from users who can't use AI
	// until an admin has edited it (ADR-045 Decision 6).
	AdminEditedAt *int64 `gorm:"column:admin_edited_at"`
	// For source "ai" only: the model's own 0-10 confidence in the
	// definition, and the prompt version that produced it, so a better prompt
	// can later re-generate the rows an older one wrote (ADR-045).
	AIQuality       *int    `gorm:"column:ai_quality"`
	AIPromptVersion *string `gorm:"column:ai_prompt_version"`
}

func (Word) TableName() string {
	return "words"
}

// AICandidate is an AI candidate definition (ADR-091): an AI answer that was
// not written to words, kept for review. english is canonical (straight
// apostrophes) and COLLATE NOCASE like words.english, so it is unique whatever
// the case. There is deliberately no user column.
type AICandidate struct {
	English       string `gorm:"column:english;type:TEXT COLLATE NOCASE;primaryKey"`
	Chinese       string `gorm:"column:chinese;not null"`
	Quality       int    `gorm:"column:quality;not null"`
	PromptVersion string `gorm:"column:prompt_version;not null"`
	Status        string `gorm:"column:status;not null;default:pending;index:idx_ai_candidates_status"` // pending | rejected
	HitCount      int    `gorm:"column:hit_count;not null;default:1"`
	FirstHitAt    int64  `gorm:"column:first_hit_at;not null"` // Unix milliseconds
	LastHitAt     int64  `gorm:"column:last_hit_at;not null"`  // Unix milliseconds
}

func (AICandidate) TableName() string {
	return "ai_candidates"
}

// AIEnglishDefinition is a shared English-English AI definition
// (ADR-135). word_id is words.id; senses is the JSON Sense list.
type AIEnglishDefinition struct {
	WordID        string `gorm:"column:word_id;primaryKey"`
	Senses        string `gorm:"column:senses;not null"` // JSON array of {pos,gloss,example}
	Quality       int    `gorm:"column:quality;not null"`
	PromptVersion string `gorm:"column:prompt_version;not null"`
	CreatedAt     int64  `gorm:"column:created_at;not null"` // Unix milliseconds
	UpdatedAt     int64  `gorm:"column:updated_at;not null"` // Unix milliseconds
}

func (AIEnglishDefinition) TableName() string {
	return "ai_english_definitions"
}

type UserDict struct {
	UserId     string `gorm:"column:user_id;primaryKey"`
	WordId     string `gorm:"column:word_id;primaryKey"`
	QueryCount int    `gorm:"column:query_count;default:0"`
	Known      bool   `gorm:"column:known;default:false"`
	CreatedAt  int64  `gorm:"column:created_at;not null"`
	UpdatedAt  int64  `gorm:"column:updated_at;not null"`
}

func (UserDict) TableName() string {
	return "user_dicts"
}

type Session struct {
	ID        string `gorm:"column:id;primaryKey"`
	UserID    string `gorm:"column:user_id"`
	CreatedAt int64  `gorm:"column:created_at"` // Unix milliseconds
	ExpiresAt int64  `gorm:"column:expires_at"` // Unix milliseconds
}

func (Session) TableName() string {
	return "sessions"
}

type SyncState struct {
	PeerAddr     string `gorm:"column:peer_addr;primaryKey"`
	LastSyncTime int64  `gorm:"column:last_sync_time;not null"` // Unix milliseconds
	UpdatedAt    int64  `gorm:"column:updated_at;not null"`     // Unix milliseconds
}

func (SyncState) TableName() string {
	return "sync_state"
}
