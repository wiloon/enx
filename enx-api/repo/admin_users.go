package repo

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"enx-api/adminuser"
	"enx-api/billing/creditledger"
	"enx-api/utils/sqlitex"
)

// AdminUsers is adminuser.Store over users, subscriptions, credit_accounts,
// credit_transactions and lookup_events (ADR-049 Decision 11-12). Now is the
// clock the balance sort uses to drop expired trials.
type AdminUsers struct {
	Now func() time.Time
}

var _ adminuser.Store = AdminUsers{}

const clerkUsersU = "u.auth_subject IS NOT NULL AND u.auth_subject != ''"

func (s AdminUsers) ListAccounts(ctx context.Context, q adminuser.ListQuery) ([]adminuser.Account, int64, error) {
	return (AcceptedAdminUsers{AdminUsers: s}).ListAccounts(ctx, q)
}
func (s AdminUsers) Account(ctx context.Context, userID string) (adminuser.Account, bool, error) {
	return (AcceptedAdminUsers{AdminUsers: s}).Account(ctx, userID)
}
func (AdminUsers) LedgerSums(ctx context.Context, userIDs []string) (map[string]map[string]adminuser.LedgerSum, error) {
	out := make(map[string]map[string]adminuser.LedgerSum, len(userIDs))
	if len(userIDs) == 0 {
		return out, nil
	}
	var rows []struct {
		UserID string
		Type   string
		Sum    int64
		Count  int64
	}
	err := sqlitex.DB.WithContext(ctx).Model(&sqlitex.CreditTransaction{}).
		Select("user_id, type, SUM(amount) AS sum, COUNT(*) AS count").
		Where("user_id IN ?", userIDs).
		Group("user_id, type").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		if out[r.UserID] == nil {
			out[r.UserID] = map[string]adminuser.LedgerSum{}
		}
		out[r.UserID][r.Type] = adminuser.LedgerSum{Sum: r.Sum, Count: r.Count}
	}
	return out, nil
}

func (AdminUsers) DailyLookups(ctx context.Context, userID string, from, to time.Time) (map[string]int64, error) {
	var rows []struct {
		Day   string
		Count int64
	}
	err := sqlitex.DB.WithContext(ctx).Model(&sqlitex.LookupEvent{}).
		Select("date(at / 1000, 'unixepoch') AS day, COUNT(*) AS count").
		Where("user_id = ? AND at >= ? AND at < ?", userID, from.UnixMilli(), to.UnixMilli()).
		Group("day").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	out := make(map[string]int64, len(rows))
	for _, r := range rows {
		out[r.Day] = r.Count
	}
	return out, nil
}

func (AdminUsers) AISpend(ctx context.Context, userID string, from, to time.Time) (map[string]int64, error) {
	var rows []struct {
		Feature string
		Credits int64
	}
	err := sqlitex.DB.WithContext(ctx).Model(&sqlitex.CreditTransaction{}).
		Select("feature, -SUM(amount) AS credits").
		Where("user_id = ? AND type IN ? AND created_at >= ? AND created_at < ?",
			userID, []string{"CONSUME", "SETTLE", "REFUND"}, from.UnixMilli(), to.UnixMilli()).
		Group("feature").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	out := make(map[string]int64, len(rows))
	for _, r := range rows {
		out[r.Feature] = r.Credits
	}
	return out, nil
}

func (AdminUsers) Transactions(ctx context.Context, userID string, q creditledger.Query) ([]creditledger.Transaction, error) {
	return CreditLedger{}.Transactions(ctx, userID, q)
}

// escapeLike makes s match literally inside a LIKE pattern with ESCAPE '\'.
func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

type accountRow struct {
	ID                  string
	Email               string
	Name                string
	UserStatus          string
	CreatedAt           time.Time
	LastLoginTime       time.Time
	Plan                sql.NullString
	Status              sql.NullString
	StripeCustomerID    sql.NullString
	SubscriptionBalance sql.NullInt64
	TopupBalance        sql.NullInt64
	TrialBalance        sql.NullInt64
	TrialExpiresAt      sql.NullInt64 // Unix seconds
	BetaBalance         sql.NullInt64
	BetaExpiresAt       sql.NullInt64 // Unix seconds
}

func (r accountRow) account() adminuser.Account {
	a := adminuser.Account{
		UserID:              r.ID,
		Email:               r.Email,
		Name:                r.Name,
		Status:              r.UserStatus,
		CreatedAt:           r.CreatedAt,
		LastLoginAt:         r.LastLoginTime,
		Plan:                r.Plan.String,
		SubscriptionStatus:  r.Status.String,
		StripeCustomerID:    r.StripeCustomerID.String,
		SubscriptionBalance: r.SubscriptionBalance.Int64,
		TopupBalance:        r.TopupBalance.Int64,
		TrialBalance:        r.TrialBalance.Int64,
		BetaBalance:         r.BetaBalance.Int64,
	}
	if r.TrialExpiresAt.Valid {
		at := time.Unix(r.TrialExpiresAt.Int64, 0)
		a.TrialExpiresAt = &at
	}
	if r.BetaExpiresAt.Valid {
		at := time.Unix(r.BetaExpiresAt.Int64, 0)
		a.BetaExpiresAt = &at
	}
	return a
}
