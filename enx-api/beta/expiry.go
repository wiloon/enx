package beta

import "time"

// MaxJoinExpiryDays bounds the days of a program's join credit expiry.
const MaxJoinExpiryDays = 365

// JoinExpiry is a program's join credit expiry (ADR-123 Decision 4): a mode
// set at creation and never changed. Days is 0 for "never", else 1 to
// MaxJoinExpiryDays. There is no absolute instant until a claim.
type JoinExpiry struct{ Days int64 }

// NewJoinExpiry checks the request's kind ("never" or "days") and, for days, its
// whole number of days; hasDays says whether the request carried one.
func NewJoinExpiry(kind string, days int64, hasDays bool) (JoinExpiry, error) {
	switch {
	case kind == "never" && !hasDays:
		return JoinExpiry{}, nil
	case kind == "days" && hasDays && days >= 1 && days <= MaxJoinExpiryDays:
		return JoinExpiry{Days: days}, nil
	}
	return JoinExpiry{}, &InvalidError{"join_credits_expiry must be {\"kind\":\"never\"} or {\"kind\":\"days\",\"days\":N} with N a whole number between 1 and 365."}
}

// Never reports whether the join credits never expire.
func (e JoinExpiry) Never() bool { return e.Days <= 0 }

// At is the instant the join credits of a claim made at claimAt expire; nil
// when they never do.
func (e JoinExpiry) At(claimAt time.Time) *time.Time {
	if e.Never() {
		return nil
	}
	t := claimAt.Add(time.Duration(e.Days) * 24 * time.Hour)
	return &t
}
