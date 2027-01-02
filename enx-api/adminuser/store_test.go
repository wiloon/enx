package adminuser_test

import (
	"context"
	"fmt"
	"sort"
	"testing"
	"time"

	"enx-api/adminuser"
	"enx-api/repo"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func listAdminUsers(t *testing.T, store *adminuser.SQLiteStore, q adminuser.ListQuery) ([]string, int64) {
	t.Helper()
	if q.Limit == 0 {
		q.Limit = 50
	}
	accounts, total, err := store.ListAccounts(context.Background(), q)
	if err != nil {
		t.Fatal(err)
	}
	ids := make([]string, len(accounts))
	for i, a := range accounts {
		ids[i] = a.UserID
	}
	sort.Strings(ids)
	return ids, total
}

// #211: the admin search box takes an email substring or a user's exact enx
// id, which support gets from the user's /account page.
func TestAdminUsersListAccounts_QueryMatchesEmailSubstringOrExactID(t *testing.T) {
	db := sqlitextest.Open(t)
	store := adminuser.NewSQLiteStore(db, repo.CreditLedger{})
	users := []sqlitex.User{
		{Id: "6f1c2d3e-aaaa", AuthSubject: "user_bob", Email: "bob_x@example.com"},
		{Id: "6f1c2d3e-bbbb", AuthSubject: "user_bobby", Email: "bobyx@example.com"},
		{Id: "9d8e7f6a-cccc", AuthSubject: "user_carol", Email: "carol@example.org"},
		{Id: "6f1c2d3e-dddd", Email: "legacy@example.com"},
	}
	if err := db.Create(&users).Error; err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name  string
		query string
		limit int
		want  string
		total int64
	}{
		{"full id", "9d8e7f6a-cccc", 0, "[9d8e7f6a-cccc]", 1},
		{"partial id", "6f1c2d3e", 0, "[]", 0},
		{"id of a user without a login subject", "6f1c2d3e-dddd", 0, "[]", 0},
		{"email substring", "example.com", 0, "[6f1c2d3e-aaaa 6f1c2d3e-bbbb]", 2},
		{"LIKE wildcards match literally", "b_x", 0, "[6f1c2d3e-aaaa]", 1},
		{"total counts past the page", "example", 1, "", 3},
		{"empty query lists everyone", "", 0, "[6f1c2d3e-aaaa 6f1c2d3e-bbbb 9d8e7f6a-cccc]", 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ids, total := listAdminUsers(t, store, adminuser.ListQuery{Query: tc.query, Sort: adminuser.SortCreated, Limit: tc.limit})
			if total != tc.total {
				t.Fatalf("total = %d, want %d", total, tc.total)
			}
			if tc.want != "" && fmt.Sprint(ids) != tc.want {
				t.Fatalf("ids = %v, want %s", ids, tc.want)
			}
			if tc.limit > 0 && len(ids) != tc.limit {
				t.Fatalf("page holds %d users, want %d", len(ids), tc.limit)
			}
		})
	}
}

func seedCreditRow(t *testing.T, db *gorm.DB, id, userID, txnType, feature string, amount int64, at time.Time) {
	t.Helper()
	if err := db.Create(&sqlitex.CreditTransaction{
		Id: id, UserId: userID, Type: txnType, Feature: feature, Amount: amount, CreatedAt: at.UnixMilli(),
	}).Error; err != nil {
		t.Fatal(err)
	}
}

func TestAdminUsersLedgerSumsTotalsEachAskedUsersRowsByType(t *testing.T) {
	db := sqlitextest.Open(t)
	store := adminuser.NewSQLiteStore(db, repo.CreditLedger{})
	at := time.Date(2026, 10, 1, 9, 0, 0, 0, time.UTC)
	seedCreditRow(t, db, "t1", "u1", "GRANT_TOPUP", "", 300, at)
	seedCreditRow(t, db, "t2", "u1", "GRANT_TOPUP", "", 200, at)
	seedCreditRow(t, db, "t3", "u1", "SETTLE", "translate_sentence", -40, at)
	seedCreditRow(t, db, "t4", "u2", "GRANT_ADMIN", "", 5, at)
	seedCreditRow(t, db, "t5", "u3", "GRANT_TOPUP", "", 999, at)

	sums, err := store.LedgerSums(context.Background(), []string{"u1", "u2", "u4"})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]map[string]adminuser.LedgerSum{
		"u1": {"GRANT_TOPUP": {Sum: 500, Count: 2}, "SETTLE": {Sum: -40, Count: 1}},
		"u2": {"GRANT_ADMIN": {Sum: 5, Count: 1}},
	}
	if fmt.Sprint(sums) != fmt.Sprint(want) {
		t.Fatalf("sums = %v, want %v (u3 not asked for, u4 has no rows)", sums, want)
	}
	if sums, err := store.LedgerSums(context.Background(), nil); err != nil || len(sums) != 0 {
		t.Fatalf("no users: %v, %v; want an empty map", sums, err)
	}
}

func TestAdminUsersDailyLookupsCountsTheUsersLookupsByUTCDateInTheRange(t *testing.T) {
	db := sqlitextest.Open(t)
	store := adminuser.NewSQLiteStore(db, repo.CreditLedger{})
	from := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 0, 2)
	for _, e := range []struct {
		user string
		at   time.Time
	}{
		{"u1", from.Add(-time.Millisecond)},
		{"u1", from},
		{"u1", from.Add(24*time.Hour - time.Millisecond)},
		{"u1", from.Add(36 * time.Hour)},
		{"u1", to},
		{"u2", from.Add(time.Hour)},
	} {
		if err := repo.AddLookupEvent(context.Background(), sqlitex.LookupEvent{UserID: e.user, At: e.at.UnixMilli(), Outcome: "allowed"}); err != nil {
			t.Fatal(err)
		}
	}

	got, err := store.DailyLookups(context.Background(), "u1", from, to)
	if err != nil {
		t.Fatal(err)
	}
	if want := map[string]int64{"2026-10-01": 2, "2026-10-02": 1}; fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("daily lookups = %v, want %v (from inclusive, to exclusive, u1 only)", got, want)
	}
}

func TestAdminUsersAISpendTotalsTheUsersAICreditsByFeatureInTheRange(t *testing.T) {
	db := sqlitextest.Open(t)
	store := adminuser.NewSQLiteStore(db, repo.CreditLedger{})
	from := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 0, 30)
	seedCreditRow(t, db, "settle", "u1", "SETTLE", "translate_sentence", -40, from)
	seedCreditRow(t, db, "consume", "u1", "CONSUME", "translate_sentence", -10, from.Add(time.Hour))
	seedCreditRow(t, db, "refund", "u1", "REFUND", "translate_sentence", 5, from.Add(2*time.Hour))
	seedCreditRow(t, db, "rephrase", "u1", "SETTLE", "rephrase", -7, from.Add(3*time.Hour))
	seedCreditRow(t, db, "topup", "u1", "GRANT_TOPUP", "", 300, from.Add(4*time.Hour))
	seedCreditRow(t, db, "before", "u1", "SETTLE", "translate_sentence", -1000, from.Add(-time.Millisecond))
	seedCreditRow(t, db, "after", "u1", "SETTLE", "translate_sentence", -1000, to)
	seedCreditRow(t, db, "other", "u2", "SETTLE", "translate_sentence", -1000, from)

	got, err := store.AISpend(context.Background(), "u1", from, to)
	if err != nil {
		t.Fatal(err)
	}
	if want := map[string]int64{"rephrase": 7, "translate_sentence": 45}; fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("AI spend = %v, want %v", got, want)
	}
}

func TestAdminUsersListAccountsSortsByBalanceAndLastLogin(t *testing.T) {
	db := sqlitextest.Open(t)
	store := adminuser.NewSQLiteStore(db, repo.CreditLedger{})
	now := time.Date(2026, 10, 16, 12, 0, 0, 0, time.UTC)
	live, expired := now.Add(time.Hour).Unix(), now.Add(-time.Hour).Unix()
	for _, u := range []struct {
		id        string
		lastLogin time.Time
		account   *sqlitex.CreditAccount
	}{
		{"a", now.Add(-3 * time.Hour), &sqlitex.CreditAccount{SubscriptionBalance: 10, TopupBalance: 5}},
		{"b", now.Add(-1 * time.Hour), &sqlitex.CreditAccount{TrialBalance: 100, TrialExpiresAt: &expired}},
		{"c", now.Add(-4 * time.Hour), &sqlitex.CreditAccount{TrialBalance: 30, TrialExpiresAt: &live}},
		{"d", now.Add(-2 * time.Hour), nil},
		{"e", now.Add(-5 * time.Hour), &sqlitex.CreditAccount{BetaBalance: 40, BetaExpiresAt: &live}},
		{"f", now.Add(-6 * time.Hour), &sqlitex.CreditAccount{BetaBalance: 500, BetaExpiresAt: &expired}},
	} {
		if err := db.Create(&sqlitex.User{
			Id: u.id, AuthSubject: "user_" + u.id, Email: u.id + "@example.com", Status: "active", CreatedAt: now, LastLoginTime: u.lastLogin,
		}).Error; err != nil {
			t.Fatal(err)
		}
		if u.account != nil {
			u.account.UserId, u.account.UpdatedAt = u.id, 1
			if err := db.Create(u.account).Error; err != nil {
				t.Fatal(err)
			}
		}
	}

	for _, tc := range []struct {
		sort adminuser.Sort
		want string
	}{
		{adminuser.SortBalance, "[e c a b d f]"},
		{adminuser.SortLastLogin, "[b d a c e f]"},
	} {
		accounts, _, err := store.ListAccounts(context.Background(), adminuser.ListQuery{Sort: tc.sort, Limit: 50, At: now})
		if err != nil {
			t.Fatal(err)
		}
		ids := make([]string, len(accounts))
		for i, a := range accounts {
			ids[i] = a.UserID
			if tc.sort != adminuser.SortBalance {
				continue
			}
			// The scanned beta pool, stored and so still shown after expiry.
			wantBeta := map[string]int64{"e": 40, "f": 500}[a.UserID]
			var wantExpiry *int64
			switch a.UserID {
			case "e":
				wantExpiry = &live
			case "f":
				wantExpiry = &expired
			}
			if a.BetaBalance != wantBeta || (a.BetaExpiresAt == nil) != (wantExpiry == nil) ||
				(wantExpiry != nil && a.BetaExpiresAt.Unix() != *wantExpiry) {
				t.Errorf("account %s: beta %d expiring %v, want %d expiring %v", a.UserID, a.BetaBalance, a.BetaExpiresAt, wantBeta, wantExpiry)
			}
		}
		if fmt.Sprint(ids) != tc.want {
			t.Errorf("sort %s: %v, want %s", tc.sort, ids, tc.want)
		}
	}

	// A pool that expires after the instant the request read is still in that
	// request's order: At, not a later clock read, decides.
	accounts, _, err := store.ListAccounts(context.Background(), adminuser.ListQuery{Sort: adminuser.SortBalance, Limit: 50, At: time.Unix(expired-1, 0)})
	if err != nil {
		t.Fatal(err)
	}
	if first := accounts[0].UserID; first != "f" {
		t.Errorf("At before f's expiry: first = %s, want f (500 still live)", first)
	}
}
