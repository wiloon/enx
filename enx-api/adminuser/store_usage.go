package adminuser

import (
	"context"
	"time"

	"enx-api/billing/creditledger"
	sqlitex "enx-api/schema"
)

func (s *SQLiteStore) LedgerSums(ctx context.Context, userIDs []string) (map[string]map[string]LedgerSum, error) {
	out := make(map[string]map[string]LedgerSum, len(userIDs))
	if len(userIDs) == 0 {
		return out, nil
	}
	var rows []struct {
		UserID string
		Type   string
		Sum    int64
		Count  int64
	}
	err := s.db.WithContext(ctx).Model(&sqlitex.CreditTransaction{}).
		Select("user_id, type, SUM(amount) AS sum, COUNT(*) AS count").
		Where("user_id IN ?", userIDs).
		Group("user_id, type").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		if out[r.UserID] == nil {
			out[r.UserID] = map[string]LedgerSum{}
		}
		out[r.UserID][r.Type] = LedgerSum{Sum: r.Sum, Count: r.Count}
	}
	return out, nil
}

func (s *SQLiteStore) DailyLookups(ctx context.Context, userID string, from, to time.Time) (map[string]int64, error) {
	var rows []struct {
		Day   string
		Count int64
	}
	err := s.db.WithContext(ctx).Model(&sqlitex.LookupEvent{}).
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

func (s *SQLiteStore) AISpend(ctx context.Context, userID string, from, to time.Time) (map[string]int64, error) {
	var rows []struct {
		Feature string
		Credits int64
	}
	err := s.db.WithContext(ctx).Model(&sqlitex.CreditTransaction{}).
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

func (s *SQLiteStore) Transactions(ctx context.Context, userID string, q creditledger.Query) ([]creditledger.Transaction, error) {
	return s.ledger.Transactions(ctx, userID, q)
}
