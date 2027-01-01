// Package adminuser answers the admin users page (ADR-049 Decision 11-15):
// who has an account, what they hold, where their credits came from and
// went. It shows accounts, billing and usage counts only, never the pages a
// user saved or the words they looked up.
package adminuser

import (
	"context"
	"errors"
	"time"

	"enx-api/billing/credit"
	"enx-api/billing/creditledger"
)

// Account is one user with their subscription and credit balances, as
// stored. A user is a users row with a login subject (ADR-036).
type Account struct {
	UserID      string
	LoginUserID string
	Email       string
	Name        string
	// Status is users.status: "active", or "disabled" (ADR-062).
	Status             string
	CreatedAt          time.Time
	LastLoginAt        time.Time
	Plan               string
	SubscriptionStatus string
	StripeCustomerID   string

	SubscriptionBalance int64
	TopupBalance        int64
	TrialBalance        int64
	TrialExpiresAt      *time.Time
	BetaBalance         int64
	BetaExpiresAt       *time.Time
	// RegistrationMethod is the verified method stored when the account was
	// created. Empty when unset. Only the users list returns it.
	RegistrationMethod string
}

// LedgerSum is the total amount and number of one user's ledger rows of one
// type.
type LedgerSum struct {
	Sum   int64
	Count int64
}

// Sort orders the users list.
type Sort string

const (
	SortCreated   Sort = "created"    // newest account first (default)
	SortLastLogin Sort = "last_login" // most recent sign-in first
	SortBalance   Sort = "balance"    // largest stored balance first
)

// ListQuery is a page of the users list as the store reads it.
type ListQuery struct {
	// Query matches a literal email substring, an exact ENX Account ID or an
	// exact Login User ID. An empty query matches everyone.
	Query  string
	Sort   Sort
	Limit  int
	Offset int
	// At is the one clock read for the request: the balance sort and every
	// row's total both drop the pools expired at At.
	At time.Time
}

// Store is what the service reads.
type Store interface {
	// ListAccounts returns one page of accounts and how many match in all.
	ListAccounts(ctx context.Context, q ListQuery) ([]Account, int64, error)
	// Account returns one account; false when there is none.
	Account(ctx context.Context, userID string) (Account, bool, error)
	// LedgerSums totals each user's ledger rows by type.
	LedgerSums(ctx context.Context, userIDs []string) (map[string]map[string]LedgerSum, error)
	// DailyLookups counts the user's lookups in [from, to) by UTC date.
	DailyLookups(ctx context.Context, userID string, from, to time.Time) (map[string]int64, error)
	// AISpend totals the credits the user's AI calls took in [from, to), by
	// feature, as positive numbers.
	AISpend(ctx context.Context, userID string, from, to time.Time) (map[string]int64, error)
	// The user's ledger, read the same way as the user's own history.
	creditledger.Store
}

// Totals is where a user's credits came from and went, over all time.
type Totals struct {
	Paid       int64 // bought: top-ups and subscription periods
	Gifted     int64 // admin grants less admin deductions, plus referral credits
	Trial      int64 // the sign-up trial
	Consumed   int64 // taken by AI calls, less refunds of failed calls
	ClawedBack int64 // taken back after Stripe refunds
}

// UserSummary is one row of the users list.
type UserSummary struct {
	Account
	// TrialSpendable is the part of the trial pool still usable now.
	TrialSpendable int64
	// BetaSpendable is the part of the beta credit pool still usable now
	// (ADR-123 Decision 4).
	BetaSpendable int64
	// Balance is what the user can spend now: both pools plus the spendable
	// trial. Negative when a refund or settle overran the top-up pool.
	Balance     int64
	Totals      Totals
	HadClawback bool
}

// ListParams is the admin's request for a page of users.
type ListParams struct {
	Query  string
	Sort   Sort
	Limit  int
	Offset int
}

// Page is one page of the users list.
type Page struct {
	Users []UserSummary
	Total int64
}

// Membership is one beta program a user joined (ADR-102), kept after the
// membership ends.
type Membership struct {
	ProgramID      int64
	Program        string
	StartedAt      time.Time
	EndedAt        *time.Time
	EndReason      string // "program_ended" or "removed" once EndedAt is set
	CreditsGranted int64
}

// MembershipSource lists all of a user's beta memberships, newest first.
type MembershipSource interface {
	MembershipsOf(ctx context.Context, userID string) ([]Membership, error)
}

// Service builds the admin users views.
type Service struct {
	store       Store
	ledger      *creditledger.Reader
	memberships MembershipSource
	stripeLive  bool
	now         func() time.Time
}

// WithMemberships makes Detail list the user's beta memberships.
func (s *Service) WithMemberships(src MembershipSource) *Service {
	s.memberships = src
	return s
}

// NewService builds the service. stripeLive picks the Stripe Dashboard's live
// or test links.
func NewService(store Store, stripeLive bool, now func() time.Time) *Service {
	return &Service{store: store, ledger: creditledger.NewReader(store), stripeLive: stripeLive, now: now}
}

// Page sizes for the users list and a user's ledger.
const (
	DefaultLimit = 50
	MaxLimit     = 200
)

// ErrInvalidSort is returned for a sort the list does not know.
var ErrInvalidSort = errors.New("adminuser: unknown sort")

// ErrUserNotFound is returned for a user id with no account.
var ErrUserNotFound = errors.New("adminuser: no such user")

// clampLimit applies the default and the cap to a requested page size.
func clampLimit(limit int) int {
	if limit <= 0 {
		return DefaultLimit
	}
	return min(limit, MaxLimit)
}

// List returns one page of users with their balances and totals.
func (s *Service) List(ctx context.Context, p ListParams) (Page, error) {
	switch p.Sort {
	case "":
		p.Sort = SortCreated
	case SortCreated, SortLastLogin, SortBalance:
	default:
		return Page{}, ErrInvalidSort
	}
	at := s.now()
	q := ListQuery{Query: p.Query, Sort: p.Sort, Limit: clampLimit(p.Limit), Offset: max(p.Offset, 0), At: at}
	accounts, total, err := s.store.ListAccounts(ctx, q)
	if err != nil {
		return Page{}, err
	}
	ids := make([]string, len(accounts))
	for i, a := range accounts {
		ids[i] = a.UserID
	}
	sums, err := s.store.LedgerSums(ctx, ids)
	if err != nil {
		return Page{}, err
	}
	page := Page{Users: make([]UserSummary, len(accounts)), Total: total}
	for i, a := range accounts {
		page.Users[i] = s.summarize(a, sums[a.UserID], at)
	}
	return page, nil
}

// UsageDays is how far back the detail page's usage goes, today included.
const UsageDays = 30

// DayCount is one UTC day's count.
type DayCount struct {
	Date  string // YYYY-MM-DD
	Count int64
}

// Detail is one user's page.
type Detail struct {
	UserSummary
	// StripeDashboardURL opens the customer in Stripe, where the amounts
	// live; "" for a user who never paid.
	StripeDashboardURL string
	// DailyLookups is the last UsageDays UTC days, oldest first, every day
	// present.
	DailyLookups []DayCount
	// AISpend is the credits AI calls took over the same days, by feature.
	AISpend map[string]int64
	// BetaMemberships is every beta the user joined, ended ones included.
	BetaMemberships []Membership
}

// Detail returns one user's summary, Stripe link and recent usage.
func (s *Service) Detail(ctx context.Context, userID string) (Detail, error) {
	a, ok, err := s.store.Account(ctx, userID)
	if err != nil {
		return Detail{}, err
	}
	if !ok {
		return Detail{}, ErrUserNotFound
	}
	sums, err := s.store.LedgerSums(ctx, []string{userID})
	if err != nil {
		return Detail{}, err
	}

	today := s.now().UTC().Truncate(24 * time.Hour)
	from, to := today.AddDate(0, 0, 1-UsageDays), today.AddDate(0, 0, 1)
	lookups, err := s.store.DailyLookups(ctx, userID, from, to)
	if err != nil {
		return Detail{}, err
	}
	spend, err := s.store.AISpend(ctx, userID, from, to)
	if err != nil {
		return Detail{}, err
	}

	var memberships []Membership
	if s.memberships != nil {
		if memberships, err = s.memberships.MembershipsOf(ctx, userID); err != nil {
			return Detail{}, err
		}
	}

	d := Detail{
		BetaMemberships:    memberships,
		UserSummary:        s.summarize(a, sums[userID], s.now()),
		StripeDashboardURL: s.stripeCustomerURL(a.StripeCustomerID),
		DailyLookups:       make([]DayCount, UsageDays),
		AISpend:            spend,
	}
	for i := range d.DailyLookups {
		date := from.AddDate(0, 0, i).Format(time.DateOnly)
		d.DailyLookups[i] = DayCount{Date: date, Count: lookups[date]}
	}
	return d, nil
}

// Transactions returns a page of userID's ledger through the reader the
// user's own history uses (ADR-063 Decision 1): newest first, before "" for
// the first page, direction "", "in" or "out".
func (s *Service) Transactions(ctx context.Context, userID, before, direction string, limit int) (creditledger.Page, error) {
	if err := creditledger.ValidateDirection(direction); err != nil {
		return creditledger.Page{}, err
	}
	if _, ok, err := s.store.Account(ctx, userID); err != nil {
		return creditledger.Page{}, err
	} else if !ok {
		return creditledger.Page{}, ErrUserNotFound
	}
	return s.ledger.Page(ctx, userID, before, direction, limit)
}

func (s *Service) stripeCustomerURL(customerID string) string {
	if customerID == "" {
		return ""
	}
	if s.stripeLive {
		return "https://dashboard.stripe.com/customers/" + customerID
	}
	return "https://dashboard.stripe.com/test/customers/" + customerID
}

func (s *Service) summarize(a Account, sums map[string]LedgerSum, at time.Time) UserSummary {
	sum := func(types ...string) int64 {
		var n int64
		for _, t := range types {
			n += sums[t].Sum
		}
		return n
	}
	trial := spendablePool(a.TrialBalance, a.TrialExpiresAt, at)
	beta := spendablePool(a.BetaBalance, a.BetaExpiresAt, at)
	return UserSummary{
		Account:        a,
		TrialSpendable: trial,
		BetaSpendable:  beta,
		Balance:        a.SubscriptionBalance + a.TopupBalance + trial + beta,
		Totals: Totals{
			Paid:       sum("GRANT_TOPUP", "GRANT_SUBSCRIPTION"),
			Gifted:     sum("GRANT_ADMIN", "DEDUCT_ADMIN", "GRANT_REFERRAL_BONUS", "GRANT_REFERRAL_REWARD", "GRANT_BETA"),
			Trial:      sum("GRANT_TRIAL"),
			Consumed:   -sum("CONSUME", "SETTLE", "REFUND"),
			ClawedBack: -sum("CLAWBACK"),
		},
		HadClawback: sums["CLAWBACK"].Count > 0,
	}
}

// spendablePool is an expiring pool's usable part (ADR-048, ADR-123): the
// ledger's rule, so the admin view and the user's own balance agree.
func spendablePool(balance int64, expiresAt *time.Time, at time.Time) int64 {
	var unix *int64
	if expiresAt != nil {
		u := expiresAt.Unix()
		unix = &u
	}
	return credit.EffectivePool(balance, unix, at)
}
