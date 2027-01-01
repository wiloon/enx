package adminuser

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"enx-api/billing/attribution"
	"enx-api/billing/credit"
	"enx-api/billing/creditledger"

	"gorm.io/gorm"
)

// SQLiteStore reads admin users against the accepted-subscription schema
// (ADR-067). Customer selection uses the same attribution rule as the Portal.
type SQLiteStore struct {
	db     *gorm.DB
	ledger creditledger.Store
}

var _ Store = (*SQLiteStore)(nil)

func NewSQLiteStore(db *gorm.DB, ledger creditledger.Store) *SQLiteStore {
	return &SQLiteStore{db: db, ledger: ledger}
}

const provisionedUsers = "u.auth_subject IS NOT NULL AND u.auth_subject != ''"

// acceptedAccountRow is one user joined with their accepted subscription.
type acceptedAccountRow struct {
	ID                  string
	LoginUserID         string
	Email               string
	Name                string
	UserStatus          string
	CreatedAt           time.Time
	LastLoginTime       time.Time
	Plan                sql.NullString
	Status              sql.NullString
	AcceptedID          sql.NullString
	AcceptedCustomerID  sql.NullString
	SubscriptionBalance sql.NullInt64
	TopupBalance        sql.NullInt64
	TrialBalance        sql.NullInt64
	TrialExpiresAt      sql.NullInt64 // Unix seconds
	BetaBalance         sql.NullInt64
	BetaExpiresAt       sql.NullInt64 // Unix seconds
	RegistrationMethod  sql.NullString
}

const acceptedAccountColumns = `u.id, u.auth_subject AS login_user_id, u.email, u.name, u.status AS user_status, u.created_at, u.last_login_time,
	s.plan, s.status, u.accepted_subscription_id AS accepted_id, s.stripe_customer_id AS accepted_customer_id,
	a.subscription_balance, a.topup_balance, a.trial_balance, a.trial_expires_at,
	a.beta_balance, a.beta_expires_at, u.registration_method`

// acceptedAccountJoins joins at most one subscription per user, so the list
// and its COUNT agree however many subscriptions the user owns.
const acceptedAccountJoins = `FROM users u
	LEFT JOIN subscriptions s ON s.stripe_subscription_id = u.accepted_subscription_id AND s.user_id = u.id
	LEFT JOIN credit_accounts a ON a.user_id = u.id`

func (s *SQLiteStore) ListAccounts(ctx context.Context, q ListQuery) ([]Account, int64, error) {
	where := provisionedUsers
	var args []any
	if q.Query != "" {
		where += ` AND (u.email LIKE ? ESCAPE '\' OR u.id = ? OR u.auth_subject = ?)`
		args = append(args, "%"+escapeLike(q.Query)+"%", q.Query, q.Query)
	}

	var total int64
	if err := s.db.WithContext(ctx).Raw("SELECT COUNT(*) FROM users u WHERE "+where, args...).Scan(&total).Error; err != nil {
		return nil, 0, err
	}

	order := "datetime(u.created_at) DESC, u.id"
	switch q.Sort {
	case SortLastLogin:
		order = "datetime(u.last_login_time) DESC, u.id"
	case SortBalance:
		// The pools are zero for a user without a credit account: the
		// expiry is NULL then, so the expiry test fails.
		nowSec := q.At.Unix()
		order = "COALESCE(a.subscription_balance, 0) + COALESCE(a.topup_balance, 0) + " +
			credit.EffectivePoolSQL("a.trial_balance", "a.trial_expires_at", nowSec) + " + " +
			credit.EffectivePoolSQL("a.beta_balance", "a.beta_expires_at", nowSec) + " DESC, u.id"
	}
	args = append(args, q.Limit, q.Offset)

	var rows []acceptedAccountRow
	err := s.db.WithContext(ctx).
		Raw("SELECT "+acceptedAccountColumns+" "+acceptedAccountJoins+" WHERE "+where+" ORDER BY "+order+" LIMIT ? OFFSET ?", args...).
		Scan(&rows).Error
	if err != nil {
		return nil, 0, err
	}
	accounts, err := s.withSelectedCustomers(ctx, rows)
	if err != nil {
		return nil, 0, err
	}
	return accounts, total, nil
}

func (s *SQLiteStore) Account(ctx context.Context, userID string) (Account, bool, error) {
	var rows []acceptedAccountRow
	err := s.db.WithContext(ctx).
		Raw("SELECT "+acceptedAccountColumns+" "+acceptedAccountJoins+" WHERE "+provisionedUsers+" AND u.id = ?", userID).
		Scan(&rows).Error
	if err != nil || len(rows) == 0 {
		return Account{}, false, err
	}
	accounts, err := s.withSelectedCustomers(ctx, rows[:1])
	if err != nil {
		return Account{}, false, err
	}
	return accounts[0], true, nil
}

// withSelectedCustomers converts rows to accounts, setting each one's Customer
// from the user's stripe_customers, oldest first (the order PortalSessionOwners
// reads them in), and the accepted subscription's stored Customer and status.
func (s *SQLiteStore) withSelectedCustomers(ctx context.Context, rows []acceptedAccountRow) ([]Account, error) {
	ids := make([]string, len(rows))
	for i, r := range rows {
		ids[i] = r.ID
	}
	owned := map[string][]string{}
	if len(ids) > 0 {
		var customers []struct {
			UserID           string
			StripeCustomerID string
		}
		if err := s.db.WithContext(ctx).
			Raw("SELECT `user_id`, `stripe_customer_id` FROM `stripe_customers` WHERE `user_id` IN ? ORDER BY `created_at`, rowid", ids).
			Scan(&customers).Error; err != nil {
			return nil, fmt.Errorf("read Stripe Customers: %w", err)
		}
		for _, c := range customers {
			owned[c.UserID] = append(owned[c.UserID], c.StripeCustomerID)
		}
	}
	accounts := make([]Account, len(rows))
	for i, r := range rows {
		customerID := attribution.SelectCustomer(owned[r.ID], attribution.Accepted{
			SubscriptionID: r.AcceptedID.String,
			CustomerID:     r.AcceptedCustomerID.String,
			Status:         r.Status.String,
		})
		accounts[i] = Account{
			UserID:              r.ID,
			LoginUserID:         r.LoginUserID,
			Email:               r.Email,
			Name:                r.Name,
			Status:              r.UserStatus,
			CreatedAt:           r.CreatedAt,
			LastLoginAt:         r.LastLoginTime,
			Plan:                r.Plan.String,
			SubscriptionStatus:  r.Status.String,
			StripeCustomerID:    customerID,
			SubscriptionBalance: r.SubscriptionBalance.Int64,
			TopupBalance:        r.TopupBalance.Int64,
			TrialBalance:        r.TrialBalance.Int64,
			TrialExpiresAt:      unixSecondsPtr(r.TrialExpiresAt),
			BetaBalance:         r.BetaBalance.Int64,
			BetaExpiresAt:       unixSecondsPtr(r.BetaExpiresAt),
			RegistrationMethod:  r.RegistrationMethod.String,
		}
	}
	return accounts, nil
}

// escapeLike makes s match literally inside a LIKE pattern with ESCAPE '\'.
func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

// unixSecondsPtr is a nullable Unix-seconds column as a time, nil for NULL.
func unixSecondsPtr(n sql.NullInt64) *time.Time {
	if !n.Valid {
		return nil
	}
	at := time.Unix(n.Int64, 0)
	return &at
}
