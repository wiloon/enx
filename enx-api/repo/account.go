package repo

import (
	"context"
	"errors"
	"time"

	"enx-api/account"
	"enx-api/account/adapters"
	"enx-api/schema"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

// Accounts is account.Users over users and every table keyed by a user id
// (ADR-062 Decision 1).
type Accounts struct{}

var _ account.Users = Accounts{}

func (Accounts) Get(ctx context.Context, userID string) (account.User, bool, error) {
	return adapters.NewUsers(sqlitex.DB, nil).Get(ctx, userID)
}

func (Accounts) SetStatus(ctx context.Context, userID string, status account.Status) error {
	return sqlitex.DB.WithContext(ctx).Model(&schema.User{}).Where("id = ?", userID).
		Updates(map[string]any{"status": string(status), "updated_at": time.Now()}).Error
}

// personalTables are the tables whose rows a deletion removes, each with its
// user id column. Kept on purpose: credit_transactions, subscriptions and
// referrals (the ledger), beta_claim_records (the identity HMAC), trial_grants (the email HMAC),
// account_deletion_gates (ADR-067's retained deletion gate), and
// active_users_daily (counts, no user ids).
var personalTables = []struct{ table, column string }{
	{"user_dicts", "user_id"},
	{"review_states", "user_id"},
	{"review_logs", "user_id"},
	{"lookup_events", "user_id"},
	{"dictionary_quota_usage", "user_id"},
	{"daily_stats", "user_id"},
	{"stats_ingest_log", "user_id"},
	{"saved_pages", "user_id"},
	{"pinned_sentences", "user_id"},
	{"reading_positions", "user_id"},
	{"user_preferences", "user_id"},
	{"reader_documents", "user_id"},
	{"feedback", "user_id"},
	{"referral_codes", "user_id"},
	{"sessions", "user_id"},
	// The memberships; the claim records and GRANT_BETA rows stay (ADR-102).
	{"beta_memberships", "user_id"},
	{"welcome_deliveries", "user_id"},
	// The balances: whatever was left is forfeited with the account.
	{"credit_accounts", "user_id"},
	{"users", "id"},
}

func (Accounts) DeleteData(ctx context.Context, userID string) error {
	return sqlitex.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return deletePersonalData(tx, userID)
	})
}

// The transaction covers every table so account removal is all-or-nothing.
func deletePersonalData(tx *gorm.DB, userID string) error {
	if err := adapters.NewRegistrationStore(tx).InvalidateForDeletion(tx.Statement.Context, userID); err != nil {
		return err
	}
	tx = sqlitex.WithoutLoggedValues(tx)
	for _, t := range personalTables {
		if err := tx.Exec("DELETE FROM "+t.table+" WHERE "+t.column+" = ?", userID).Error; err != nil {
			return err
		}
	}
	return nil
}

// TrialGrants is account.TrialGrants over trial_grants (ADR-062 Decision 3).
// Hash is the email HMAC, for the lookups that start from a user id.
type TrialGrants struct {
	Hash   func(email string) string
	WeChat bool
	DB     *gorm.DB
}

var _ account.TrialGrants = TrialGrants{}

func (g TrialGrants) Record(ctx context.Context, emailHMAC, userID string, at time.Time) error {
	key := adapters.TrialIdentityKey{Kind: adapters.TrialIdentityEmail, HMAC: emailHMAC}
	_, err := adapters.NewTrialGrantRecords(g.db()).Record(ctx, key, userID, at)
	return err
}

func (g TrialGrants) Delete(ctx context.Context, emailHMAC string) error {
	return adapters.NewTrialGrantRecords(g.db()).Reset(ctx, adapters.TrialIdentityKey{Kind: adapters.TrialIdentityEmail, HMAC: emailHMAC})
}

// EmailHMACOf is the HMAC of userID's email; "" when the user has none or no
// key is configured.
func (g TrialGrants) EmailHMACOf(ctx context.Context, userID string) (string, error) {
	var u schema.User
	err := g.db().WithContext(ctx).Select("email").Where("id = ?", userID).First(&u).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return g.Hash(u.Email), nil
}

func (g TrialGrants) KeyOf(ctx context.Context, userID string) (adapters.TrialIdentityKey, error) {
	var hash string
	if !g.WeChat {
		var err error
		hash, err = g.EmailHMACOf(ctx, userID)
		if err != nil {
			return adapters.TrialIdentityKey{}, err
		}
	}
	return adapters.NewUsers(g.db()).TrialKey(ctx, userID, g.WeChat, hash)
}

func (g TrialGrants) db() *gorm.DB {
	if g.DB != nil {
		return g.DB
	}
	return sqlitex.DB
}

// TrialUsedByAnotherAccount also fails closed when the account has no trial identity.
func (g TrialGrants) TrialUsedByAnotherAccount(ctx context.Context, userID string) (bool, error) {
	key, err := g.KeyOf(ctx, userID)
	if err != nil {
		return false, err
	}
	return adapters.NewTrialGrantRecords(g.db()).BlocksRewards(ctx, key, userID)
}

// Backfill writes a record for every user with an email (ADR-062 Decision
// 3's migration), so an account from before trial_grants existed cannot be
// deleted and re-registered for a second trial. A record already there is
// kept. Safe to rerun; it returns how many records it added.
func (g TrialGrants) Backfill(ctx context.Context, at time.Time) (int, error) {
	var users []schema.User
	if err := g.db().WithContext(ctx).Select("id", "email").
		Where("email IS NOT NULL AND email != ''").Order("created_at, id").Find(&users).Error; err != nil {
		return 0, err
	}
	added := 0
	records := adapters.NewTrialGrantRecords(g.db())
	for _, u := range users {
		h := g.Hash(u.Email)
		if h == "" {
			continue
		}
		inserted, err := records.Record(ctx, adapters.TrialIdentityKey{Kind: adapters.TrialIdentityEmail, HMAC: h}, u.Id, at)
		if err != nil {
			return added, err
		}
		if inserted {
			added++
		}
	}
	return added, nil
}
