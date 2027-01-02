package httpapi_test

import (
	"encoding/json"
	"fmt"
	"reflect"
	"testing"
	"time"

	sqlitex "enx-api/schema"

	"gorm.io/gorm"
)

// neverExpiry is the join_credits_expiry of a program whose credits never expire.
var neverExpiry = map[string]any{"kind": "never"}

// daysExpiry is a days join_credits_expiry; pass a float64 to compare a decoded
// response, so a JSON string "30" never equals the JSON number 30.
func daysExpiry(n any) map[string]any { return map[string]any{"kind": "days", "days": n} }

func TestAdminProgramsStoreAndReturnJoinCreditsExpiry(t *testing.T) {
	e := newAdminEnv(t)
	for name, tc := range map[string]struct{ req, want map[string]any }{
		"never": {neverExpiry, neverExpiry}, "days": {daysExpiry(30), daysExpiry(30.0)},
		"one": {daysExpiry(1), daysExpiry(1.0)}, "year": {daysExpiry(365), daysExpiry(365.0)},
	} {
		want := tc.want
		code, body := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": name, "join_credits": 10, "join_credits_expiry": tc.req, "ends_at": endsAt})
		if code != 200 || !reflect.DeepEqual(obj(t, body, "program")["join_credits_expiry"], want) {
			t.Fatalf("create %s = %d %v, want %v", name, code, body, want)
		}
	}
	_, progs := e.programs(t)
	got := map[string]any{}
	for _, p := range progs {
		m := p.(map[string]any)
		got[m["name"].(string)] = m["join_credits_expiry"]
	}
	if !reflect.DeepEqual(got["never"], neverExpiry) || !reflect.DeepEqual(got["days"], daysExpiry(30.0)) {
		t.Errorf("list = %v", got)
	}

	// Extend and end keep returning the stored object.
	_, body := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": "X", "join_credits": 10, "join_credits_expiry": daysExpiry(7), "ends_at": endsAt})
	id := int(obj(t, body, "program")["id"].(float64))
	code, body := e.admin(t, "PATCH", fmt.Sprintf("/admin/beta/programs/%d", id), map[string]any{"ends_at": endsAt + 1000})
	if code != 200 || !reflect.DeepEqual(obj(t, body, "program")["join_credits_expiry"], daysExpiry(7.0)) {
		t.Errorf("extend = %d %v", code, body)
	}
	code, body = e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/end", id), nil)
	if code != 200 || !reflect.DeepEqual(obj(t, body, "program")["join_credits_expiry"], daysExpiry(7.0)) {
		t.Errorf("end = %d %v", code, body)
	}
}

func TestCreateProgramRejectsInvalidJoinCreditsExpiry(t *testing.T) {
	e := newAdminEnv(t)
	if code, body := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": "Ok", "join_credits": 10, "join_credits_expiry": neverExpiry, "ends_at": endsAt}); code != 200 {
		t.Fatal(code, body)
	}
	bad := map[string]any{
		"missing":         nil,
		"null":            json.RawMessage("null"),
		"not an object":   "never",
		"zero days":       daysExpiry(0),
		"366 days":        daysExpiry(366),
		"negative days":   daysExpiry(-1),
		"fractional days": json.RawMessage(`{"kind":"days","days":1.5}`),
		"days as string":  daysExpiry("7"),
		"days missing":    map[string]any{"kind": "days"},
		"never with days": map[string]any{"kind": "never", "days": 5},
		"unknown kind":    map[string]any{"kind": "forever"},
		"empty kind":      map[string]any{},
		"huge days":       json.RawMessage(`{"kind":"days","days":1e30}`),
		"rounds into 365": json.RawMessage(`{"kind":"days","days":365.0000000000001}`),
		"null days":       json.RawMessage(`{"kind":"days","days":null}`),
		"never extra":     json.RawMessage(`{"kind":"never","expires_at":123}`),
		"days extra":      json.RawMessage(`{"kind":"days","days":7,"extra":1}`),
		"capital Kind":    json.RawMessage(`{"Kind":"never"}`),
		"capital Days":    json.RawMessage(`{"kind":"days","Days":7}`),
		"duplicate key":   json.RawMessage(`{"kind":"never","kind":"never","days":5}`),
		"duplicate days":  json.RawMessage(`{"kind":"days","days":0,"days":7}`),
		"duplicate kind":  json.RawMessage(`{"kind":"forever","kind":"never"}`),
	}
	e.rejectsEachProgram(t, "join_credits_expiry", map[string]any{"join_credits": 10, "ends_at": endsAt}, bad)
}

func TestPreChangeProgramListsAsNeverAndClaimCreditsTopUp(t *testing.T) {
	db := openPreChange(t, "join_credits_expiry_days", func(db *gorm.DB) {
		execSQL(t, db,
			insertUserSQL("u1", "a@example.com"),
			"INSERT INTO beta_programs (id, name, created_at, join_credits) VALUES (1, 'Old', 1, 400)",
			"INSERT INTO beta_invite_links (program_id, token, max_claims, claim_count, created_at) VALUES (1, 'tok', 5, 0, 1)",
		)
	})
	e := newAdminEnvOn(t, db, 1000)
	_, progs := e.programs(t)
	if len(progs) != 1 || !reflect.DeepEqual(progs[0].(map[string]any)["join_credits_expiry"], neverExpiry) {
		t.Fatalf("list = %v, want never", progs)
	}
	if code, body := e.call(t, "POST", "/beta/invites/tok/claim", "u1", false, nil); code != 200 {
		t.Fatalf("claim = %d %v", code, body)
	}
	acct := creditAccount(t, db, "u1")
	if acct.TopupBalance != 400 || acct.BetaBalance != 0 || acct.BetaExpiresAt != nil {
		t.Errorf("account = %+v, want 400 in the top-up pool", acct)
	}
}

func creditAccount(t *testing.T, db *gorm.DB, userID string) sqlitex.CreditAccount {
	t.Helper()
	var a sqlitex.CreditAccount
	if err := db.First(&a, "user_id = ?", userID).Error; err != nil {
		t.Fatal(err)
	}
	return a
}

func TestClaimPutsJoinCreditsInThePoolTheExpiryNames(t *testing.T) {
	e := newEnv(t, "k")
	e.user(t, "never", "never@example.com")
	e.user(t, "days", "days@example.com")
	e.link(t, "never-tok", nil)
	e.link(t, "days-tok", func(p *sqlitex.BetaProgram, _ *sqlitex.BetaInviteLink) { p.JoinCreditsExpiryDays = 30 })
	for tok, user := range map[string]string{"never-tok": "never", "days-tok": "days"} {
		if code, body, _ := e.do(t, "POST", "/beta/invites/"+tok+"/claim", user); code != 200 {
			t.Fatalf("claim %s = %d %v", tok, code, body)
		}
	}
	if a := creditAccount(t, e.db, "never"); a.TopupBalance != 500 || a.BetaBalance != 0 || a.BetaExpiresAt != nil {
		t.Errorf("never account = %+v", a)
	}
	a := creditAccount(t, e.db, "days")
	want := at.Add(30 * 24 * time.Hour).Unix()
	if a.BetaBalance != 500 || a.TopupBalance != 0 || a.BetaExpiresAt == nil || *a.BetaExpiresAt != want {
		t.Errorf("days account = %+v, want 500 beta credits expiring at %d", a, want)
	}
}

func TestClaimReturnsTheActualJoinCreditsExpiry(t *testing.T) {
	e := newEnv(t, "k")
	e.user(t, "reader", "reader@example.com")

	for _, tc := range []struct {
		token string
		days  int64
		want  any
	}{
		{"first", 60, float64(at.Add(60 * 24 * time.Hour).Unix())},
		{"shorter", 30, float64(at.Add(60 * 24 * time.Hour).Unix())},
		{"never", 0, nil},
	} {
		e.link(t, tc.token, func(p *sqlitex.BetaProgram, _ *sqlitex.BetaInviteLink) {
			p.JoinCreditsExpiryDays = tc.days
		})
		code, body, _ := e.do(t, "POST", "/beta/invites/"+tc.token+"/claim", "reader")
		if code != 200 || body["creditsExpireAt"] != tc.want {
			t.Fatalf("claim %s = %d %v, want creditsExpireAt %v", tc.token, code, body, tc.want)
		}
	}
}

func TestInvitePreviewsReturnJoinCreditsExpiry(t *testing.T) {
	e := newEnv(t, "k")
	e.user(t, "u1", "u1@example.com")
	e.link(t, "days-tok", func(p *sqlitex.BetaProgram, _ *sqlitex.BetaInviteLink) { p.JoinCreditsExpiryDays = 14 })
	e.link(t, "never-tok", nil)
	for _, path := range []string{"/beta/invites/", "/api/beta/invite-previews/"} {
		for tok, want := range map[string]map[string]any{"days-tok": daysExpiry(14.0), "never-tok": neverExpiry} {
			code, body, _ := e.do(t, "GET", path+tok, "u1")
			if code != 200 || !reflect.DeepEqual(body["joinCreditsExpiry"], want) {
				t.Errorf("GET %s%s = %d %v, want joinCreditsExpiry %v", path, tok, code, body, want)
			}
		}
		code, body, _ := e.do(t, "GET", path+"nope", "u1")
		if _, present := body["joinCreditsExpiry"]; code != 200 || present {
			t.Errorf("GET %snope = %d %v, want no joinCreditsExpiry", path, code, body)
		}
	}
}
