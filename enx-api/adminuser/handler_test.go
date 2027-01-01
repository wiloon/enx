package adminuser

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

type fakeMemberships struct {
	byUser map[string][]Membership
	err    error
}

func (f fakeMemberships) MembershipsOf(_ context.Context, userID string) ([]Membership, error) {
	return f.byUser[userID], f.err
}

// ADR-102 Decision 7: the detail shows every beta the user was in, ended or not.
func TestDetailListsAllBetaMemberships(t *testing.T) {
	ended := time.Date(2026, 10, 10, 0, 0, 0, 0, time.UTC)
	src := fakeMemberships{byUser: map[string][]Membership{"u1": {
		{ProgramID: 2, Program: "Spring", StartedAt: time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), CreditsGranted: 500},
		{ProgramID: 1, Program: "Alpha", StartedAt: time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC), EndedAt: &ended, EndReason: "removed", CreditsGranted: 300},
	}}}
	store := &fakeStore{accounts: []Account{{UserID: "u1"}, {UserID: "u2"}}}
	clock := func() time.Time { return now }
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/users/:id", NewHandler(NewService(store, false, clock).WithMemberships(src)).Detail)

	w := get(r, "/users/u1")
	var body struct {
		BetaMemberships []map[string]any `json:"betaMemberships"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusOK {
		t.Fatalf("got %d %s (%v)", w.Code, w.Body.String(), err)
	}
	want := `[map[creditsGranted:500 endReason:<nil> endedAt:<nil> program:Spring programId:2 startedAt:2026-10-01T00:00:00Z] ` +
		`map[creditsGranted:300 endReason:removed endedAt:2026-10-10T00:00:00Z program:Alpha programId:1 startedAt:2026-09-01T00:00:00Z]]`
	if got := fmt.Sprint(body.BetaMemberships); got != want {
		t.Fatalf("betaMemberships = %s\nwant %s", got, want)
	}

	if w := get(r, "/users/u2"); !strings.Contains(w.Body.String(), `"betaMemberships":[]`) {
		t.Fatalf("user without memberships: %s, want an empty betaMemberships array", w.Body.String())
	}

	src.err = errors.New("boom")
	r2 := gin.New()
	r2.GET("/users/:id", NewHandler(NewService(store, false, clock).WithMemberships(src)).Detail)
	if w := get(r2, "/users/u1"); w.Code != http.StatusInternalServerError {
		t.Fatalf("membership lookup failure: status %d, want 500", w.Code)
	}
}

func adminUsersAPI(store Store) *gin.Engine {
	gin.SetMode(gin.TestMode)
	h := NewHandler(NewService(store, false, func() time.Time { return now }))
	r := gin.New()
	r.GET("/users", h.List)
	r.GET("/users/:id", h.Detail)
	r.GET("/users/:id/transactions", h.Transactions)
	return r
}

func get(r *gin.Engine, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
	return w
}

func TestListIncludesRegistrationMethodOnlyWhenSet(t *testing.T) {
	store := &fakeStore{accounts: []Account{
		{UserID: "u1", LoginUserID: "sub_wechat", Email: "w@example.com", RegistrationMethod: "wechat"},
		{UserID: "u2", LoginUserID: "sub_plain", Email: "p@example.com"},
	}}
	r := adminUsersAPI(store)

	var list struct {
		Users []map[string]any `json:"users"`
	}
	w := get(r, "/users")
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil || w.Code != http.StatusOK || len(list.Users) != 2 {
		t.Fatalf("list: %d %s (%v)", w.Code, w.Body.String(), err)
	}
	if list.Users[0]["registrationMethod"] != "wechat" || list.Users[0]["loginUserId"] != "sub_wechat" {
		t.Fatalf("wechat row = %v", list.Users[0])
	}
	if _, ok := list.Users[1]["registrationMethod"]; ok {
		t.Fatalf("unset row includes registrationMethod: %v", list.Users[1])
	}
	detail := get(r, "/users/u1")
	var detailBody struct {
		User map[string]any `json:"user"`
	}
	if err := json.Unmarshal(detail.Body.Bytes(), &detailBody); err != nil || detail.Code != http.StatusOK || detailBody.User["id"] != "u1" {
		t.Fatalf("detail: %d %s (%v)", detail.Code, detail.Body.String(), err)
	}
	if _, ok := detailBody.User["registrationMethod"]; ok {
		t.Fatalf("detail user includes registrationMethod: %v", detailBody.User)
	}
}

func TestListAnswersEachUserWithBalancesAndTotals(t *testing.T) {
	east := time.FixedZone("UTC+8", 8*3600)
	trialEnds := now.Add(time.Hour)
	store := &fakeStore{
		accounts: []Account{{
			UserID: "u1", LoginUserID: "sub_ann", Email: "a@example.com", Name: "Ann", Status: "active",
			CreatedAt: time.Date(2026, 10, 1, 8, 0, 0, 0, east), Plan: "pro", SubscriptionStatus: "active",
			SubscriptionBalance: 100, TopupBalance: 20, TrialBalance: 50, TrialExpiresAt: &trialEnds,
		}},
		ledger: []Transaction{row("u1", "GRANT_TOPUP", 300), row("u1", "CLAWBACK", -90)},
	}

	w := get(adminUsersAPI(store), "/users")

	want := `{"success":true,"total":1,"users":[{` +
		`"balances":{"beta":0,"betaExpiresAt":null,"subscription":100,"topup":20,"total":170,"trial":50,"trialExpiresAt":"2026-10-16T13:00:00Z"},` +
		`"createdAt":"2026-10-01T00:00:00Z","email":"a@example.com","hadClawback":true,"id":"u1","lastLoginAt":null,` +
		`"loginUserId":"sub_ann","name":"Ann","plan":"pro","status":"active","subscriptionStatus":"active",` +
		`"totals":{"clawedBack":90,"consumed":0,"gifted":0,"paid":300,"trial":0}}]}`
	if w.Code != http.StatusOK || w.Body.String() != want {
		t.Fatalf("got %d %s\nwant 200 %s", w.Code, w.Body.String(), want)
	}
}

// ADR-123 Decision 4: the beta credit pool counts in the total until its expiry,
// before any sweep, the way the trial does.
func TestBalancesCountTheBetaPoolOnlyUntilItExpires(t *testing.T) {
	later, earlier := now.Add(time.Hour), now.Add(-time.Hour)
	store := &fakeStore{accounts: []Account{
		{UserID: "live", TopupBalance: 10, BetaBalance: 40, BetaExpiresAt: &later},
		{UserID: "expired", TopupBalance: 10, BetaBalance: 40, BetaExpiresAt: &earlier},
		{UserID: "none", TopupBalance: 10},
		{UserID: "empty", TopupBalance: 10, BetaExpiresAt: &later},
	}}
	r := adminUsersAPI(store)

	// Raw JSON, so an omitted key fails where a decoded zero would pass.
	type balances struct {
		Beta          json.RawMessage `json:"beta"`
		BetaExpiresAt json.RawMessage `json:"betaExpiresAt"`
		Total         json.RawMessage `json:"total"`
	}
	live := fmt.Sprint(later.Unix())
	want := map[string]balances{
		"live":    {Beta: json.RawMessage("40"), BetaExpiresAt: json.RawMessage(live), Total: json.RawMessage("50")},
		"expired": {Beta: json.RawMessage("0"), BetaExpiresAt: json.RawMessage("null"), Total: json.RawMessage("10")},
		"none":    {Beta: json.RawMessage("0"), BetaExpiresAt: json.RawMessage("null"), Total: json.RawMessage("10")},
		"empty":   {Beta: json.RawMessage("0"), BetaExpiresAt: json.RawMessage("null"), Total: json.RawMessage("10")},
	}
	check := func(endpoint, id string, got balances) {
		t.Helper()
		w := want[id]
		if string(got.Beta) != string(w.Beta) || string(got.BetaExpiresAt) != string(w.BetaExpiresAt) || string(got.Total) != string(w.Total) {
			t.Errorf("%s %s: beta %s expiring %s total %s, want beta %s expiring %s total %s", endpoint, id,
				got.Beta, got.BetaExpiresAt, got.Total, w.Beta, w.BetaExpiresAt, w.Total)
		}
	}
	for id := range want {
		var detail struct {
			User struct {
				Balances balances `json:"balances"`
			} `json:"user"`
		}
		w := get(r, "/users/"+id)
		if err := json.Unmarshal(w.Body.Bytes(), &detail); err != nil || w.Code != http.StatusOK {
			t.Fatalf("detail %s: %d %s (%v)", id, w.Code, w.Body.String(), err)
		}
		check("detail", id, detail.User.Balances)
	}

	var list struct {
		Users []struct {
			ID       string   `json:"id"`
			Balances balances `json:"balances"`
		} `json:"users"`
	}
	if err := json.Unmarshal(get(r, "/users").Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Users) != len(want) {
		t.Fatalf("list has %d users, want %d", len(list.Users), len(want))
	}
	seen := map[string]int{}
	for _, u := range list.Users {
		seen[u.ID]++
		check("list", u.ID, u.Balances)
	}
	for id := range want {
		if seen[id] != 1 {
			t.Errorf("list has user %s %d times, want exactly once", id, seen[id])
		}
	}
}

// The balance sort and the totals read one clock per request: a pool that
// expires between the store's read and the response's totals can't make a row
// outrank a higher total.
func TestListReadsTheClockOnceSoSortAndTotalsAgree(t *testing.T) {
	reads := 0
	clock := func() time.Time { // each later read is past the pool's expiry
		reads++
		return now.Add(time.Duration(reads-1) * 2 * time.Hour)
	}
	expires := now.Add(time.Hour)
	store := &recordingStore{fakeStore: fakeStore{accounts: []Account{{UserID: "u", BetaBalance: 40, BetaExpiresAt: &expires}}}}
	page, err := NewService(store, false, clock).List(context.Background(), ListParams{Sort: SortBalance})
	if err != nil {
		t.Fatal(err)
	}
	if !store.got.At.Equal(now) || page.Users[0].Balance != 40 {
		t.Errorf("query At = %v, total = %d; want At %v and total 40 from the same read (%d reads)", store.got.At, page.Users[0].Balance, now, reads)
	}
}

func TestListHandsTheSearchSortAndPageToTheStore(t *testing.T) {
	store := &recordingStore{}

	if w := get(adminUsersAPI(store), "/users?q=ex&sort=balance&limit=5&offset=10"); w.Code != http.StatusOK {
		t.Fatalf("status %d %s", w.Code, w.Body.String())
	}
	if want := (ListQuery{Query: "ex", Sort: SortBalance, Limit: 5, Offset: 10, At: now}); store.got != want {
		t.Fatalf("store query = %+v, want %+v", store.got, want)
	}
}

func TestListRejectsBadParameters(t *testing.T) {
	for _, query := range []string{"sort=email", "limit=abc", "offset=x"} {
		if w := get(adminUsersAPI(&fakeStore{}), "/users?"+query); w.Code != http.StatusBadRequest {
			t.Errorf("?%s: status %d %s, want 400", query, w.Code, w.Body.String())
		}
	}
}

func TestDetailAnswersTheUserWithUsageAndAISpendBiggestFirst(t *testing.T) {
	store := &fakeStore{
		accounts: []Account{{UserID: "u1", Email: "a@example.com", StripeCustomerID: "cus_1"}},
		lookups:  map[string]map[string]int64{"u1": {"2026-10-16": 4}},
		spend:    map[string]map[string]int64{"u1": {"rephrase": 30, "translate_sentence": 120, "idiom_notes": 30}},
	}

	w := get(adminUsersAPI(store), "/users/u1")

	var body struct {
		User         map[string]any
		DailyLookups []struct {
			Date  string
			Count int64
		}
		AISpend []struct {
			Feature string
			Credits int64
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusOK {
		t.Fatalf("got %d %s (%v)", w.Code, w.Body.String(), err)
	}
	if body.User["id"] != "u1" || body.User["stripeCustomerId"] != "cus_1" ||
		body.User["stripeDashboardUrl"] != "https://dashboard.stripe.com/test/customers/cus_1" {
		t.Fatalf("user = %v", body.User)
	}
	if n := len(body.DailyLookups); n != UsageDays || body.DailyLookups[n-1].Date != "2026-10-16" || body.DailyLookups[n-1].Count != 4 {
		t.Fatalf("dailyLookups = %+v, want %d days ending 2026-10-16 with 4", body.DailyLookups, UsageDays)
	}
	if got, want := fmt.Sprint(body.AISpend), "[{translate_sentence 120} {idiom_notes 30} {rephrase 30}]"; got != want {
		t.Fatalf("aiSpend = %s, want %s (biggest first, ties by feature)", got, want)
	}
}

func TestDetailOfAnUnknownUserIsNotFound(t *testing.T) {
	if w := get(adminUsersAPI(&fakeStore{}), "/users/nobody"); w.Code != http.StatusNotFound {
		t.Fatalf("status %d %s, want 404", w.Code, w.Body.String())
	}
}

// ADR-063 Decision 3: the admin's timeline keeps every field the user's own
// history drops, plus each row's source.
func TestTransactionsAnswerEachRowWithTheAdminsFields(t *testing.T) {
	store := &fakeStore{
		accounts: []Account{{UserID: "u1"}},
		ledger: []Transaction{
			{ID: "t1", Seq: 1, UserID: "u1", Type: "CLAWBACK", Amount: -90, BalanceAfter: 210, Note: "ch_1",
				CreatedAt: time.Date(2026, 10, 16, 20, 0, 0, 0, time.FixedZone("UTC+8", 8*3600))},
		},
	}

	w := get(adminUsersAPI(store), "/users/u1/transactions?limit=1")

	want := `{"next":"1792152000000_1","success":true,"transactions":[{"amount":-90,"balanceAfter":210,` +
		`"createdAt":"2026-10-16T12:00:00Z","feature":"","id":"t1","note":"ch_1","source":"refund","totalBalanceAfter":null,"type":"CLAWBACK"}]}`
	if w.Code != http.StatusOK || w.Body.String() != want {
		t.Fatalf("got %d %s\nwant 200 %s", w.Code, w.Body.String(), want)
	}
}

func TestTransactionsMapEachRefusalToItsStatus(t *testing.T) {
	store := &fakeStore{accounts: []Account{{UserID: "u1"}}}
	for _, tc := range []struct {
		path string
		want int
	}{
		{"/users/nobody/transactions", http.StatusNotFound},
		{"/users/u1/transactions?before=not-a-cursor", http.StatusBadRequest},
		{"/users/u1/transactions?direction=added", http.StatusBadRequest},
		{"/users/nobody/transactions?direction=added", http.StatusBadRequest},
		{"/users/u1/transactions?limit=abc", http.StatusBadRequest},
	} {
		if w := get(adminUsersAPI(store), tc.path); w.Code != tc.want {
			t.Errorf("%s: status %d %s, want %d", tc.path, w.Code, w.Body.String(), tc.want)
		}
	}
}

func TestAnEmptyLimitOrOffsetIsReadAsAbsent(t *testing.T) {
	absent, empty := &recordingStore{}, &recordingStore{}
	if w := get(adminUsersAPI(absent), "/users"); w.Code != http.StatusOK {
		t.Fatalf("absent: status %d %s", w.Code, w.Body.String())
	}
	if w := get(adminUsersAPI(empty), "/users?limit=&offset="); w.Code != http.StatusOK {
		t.Fatalf("empty: status %d %s", w.Code, w.Body.String())
	}
	if empty.got != absent.got {
		t.Fatalf("store query = %+v, want %+v as when absent", empty.got, absent.got)
	}

	store := &fakeStore{accounts: []Account{{UserID: "u1"}}}
	without := get(adminUsersAPI(store), "/users/u1/transactions")
	with := get(adminUsersAPI(store), "/users/u1/transactions?limit=")
	if with.Code != http.StatusOK || with.Body.String() != without.Body.String() {
		t.Fatalf("?limit=: got %d %s\nwant 200 %s", with.Code, with.Body.String(), without.Body.String())
	}
}
