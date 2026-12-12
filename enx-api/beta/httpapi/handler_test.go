package httpapi_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/beta"
	"enx-api/beta/adapters"
	"enx-api/beta/httpapi"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var at = time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

type env struct {
	db     *gorm.DB
	router *gin.Engine
}

// newEnv wires the handlers over the real store. key is the HMAC key and
func newEnv(t *testing.T, key string) env {
	t.Helper()
	return newEnvOn(t, sqlitextest.Open(t), key)
}

// newEnvOn is newEnv over an already opened database.
func newEnvOn(t *testing.T, db *gorm.DB, key string) env {
	t.Helper()
	return newEnvClocks(t, db, key, func() time.Time { return at }, func() time.Time { return at })
}

// newEnvSplitClock is newEnv where the service and the store, which reads its
// clock inside the claim transaction, have their own clocks.
func newEnvSplitClock(t *testing.T, serviceNow, storeNow func() time.Time) env {
	t.Helper()
	return newEnvClocks(t, sqlitextest.Open(t), "k", serviceNow, storeNow)
}

func newEnvClocks(t *testing.T, db *gorm.DB, key string, serviceNow, storeNow func() time.Time) env {
	t.Helper()
	gin.SetMode(gin.TestMode)
	svc := beta.NewService(adapters.NewStore(db, account.NewEmailHMAC(key), storeNow), serviceNow)
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set("user_id", c.GetHeader("X-User")) })
	httpapi.NewHandler(svc).Register(r)
	httpapi.NewHandler(svc).RegisterPublic(r)
	return env{db, r}
}

func (e env) do(t *testing.T, method, path, user string) (int, map[string]any, http.Header) {
	t.Helper()
	req := httptest.NewRequest(method, path, nil)
	req.Header.Set("X-User", user)
	w := httptest.NewRecorder()
	e.router.ServeHTTP(w, req)
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %q: %v", w.Body.String(), err)
	}
	return w.Code, body, w.Header()
}

func (e env) user(t *testing.T, id, email string) {
	t.Helper()
	if err := e.db.Create(&sqlitex.User{Id: id, AuthSubject: "sub_" + id, Email: email, Status: "active", CreatedAt: at}).Error; err != nil {
		t.Fatal(err)
	}
}

func (e env) link(t *testing.T, token string, mutate func(*sqlitex.BetaProgram, *sqlitex.BetaInviteLink)) sqlitex.BetaInviteLink {
	t.Helper()
	p := sqlitex.BetaProgram{Name: "Alpha " + token, JoinCredits: 500, CreatedAt: 1}
	l := sqlitex.BetaInviteLink{Token: token, MaxClaims: 5, CreatedAt: 1}
	if mutate != nil {
		mutate(&p, &l)
	}
	if err := e.db.Create(&p).Error; err != nil {
		t.Fatal(err)
	}
	l.ProgramId = p.Id
	if err := e.db.Create(&l).Error; err != nil {
		t.Fatal(err)
	}
	return l
}

func (e env) writes(t *testing.T) int64 {
	t.Helper()
	var total, n int64
	for _, m := range []any{&sqlitex.BetaMembership{}, &sqlitex.BetaClaimRecord{}, &sqlitex.CreditTransaction{}} {
		e.db.Model(m).Count(&n)
		total += n
	}
	var links []sqlitex.BetaInviteLink
	e.db.Find(&links)
	for _, l := range links {
		total += l.ClaimCount
	}
	return total
}

func TestInviteStatesOverHTTP(t *testing.T) {
	email := "a@example.com"
	ended := int64(5)
	past := at.Add(-time.Hour).UnixMilli()
	tests := []struct {
		name   string
		setup  func(e env)
		key    string
		token  string
		status int
		state  string
		msg    string
	}{
		{name: "not found", token: "nope", status: 404, state: "not_found"},
		{name: "program ended", setup: func(e env) {
			e.link(t, "tok", func(p *sqlitex.BetaProgram, _ *sqlitex.BetaInviteLink) { p.EndedAt = &ended })
		}, status: 409, state: "program_ended"},
		{name: "no HMAC key", setup: func(e env) { e.link(t, "tok", nil) }, key: "-", status: 503, state: "unavailable", msg: "Beta sign-up is not available right now."},
		{name: "no join credits", setup: func(e env) {
			e.link(t, "tok", func(p *sqlitex.BetaProgram, _ *sqlitex.BetaInviteLink) { p.JoinCredits = 0 })
		}, status: 503, state: "unavailable"},
		{name: "revoked", setup: func(e env) {
			e.link(t, "tok", func(_ *sqlitex.BetaProgram, l *sqlitex.BetaInviteLink) { l.RevokedAt = &ended })
		}, status: 409, state: "revoked"},
		{name: "expired", setup: func(e env) {
			e.link(t, "tok", func(_ *sqlitex.BetaProgram, l *sqlitex.BetaInviteLink) { l.ExpiresAt = &past })
		}, status: 409, state: "expired"},
		{name: "wrong email on a full link", setup: func(e env) {
			e.link(t, "tok", func(_ *sqlitex.BetaProgram, l *sqlitex.BetaInviteLink) {
				other := "secret@example.com"
				l.AllowedEmail, l.MaxClaims, l.ClaimCount = &other, 1, 1
			})
		}, status: 409, state: "wrong_email", msg: "This invite is for a different email address."},
		{name: "full", setup: func(e env) {
			e.link(t, "tok", func(_ *sqlitex.BetaProgram, l *sqlitex.BetaInviteLink) { l.MaxClaims, l.ClaimCount = 1, 1 })
		}, status: 409, state: "full"},
		{name: "ended membership", setup: func(e env) {
			l := e.link(t, "tok", nil)
			r := "removed"
			e.db.Create(&sqlitex.BetaMembership{ProgramId: l.ProgramId, UserId: "u1", InviteLinkId: l.Id, StartedAt: 1, EndedAt: &ended, EndReason: &r})
		}, status: 409, state: "already_claimed"},
		{name: "active member of a spent private link", setup: func(e env) {
			l := e.link(t, "tok", func(_ *sqlitex.BetaProgram, l *sqlitex.BetaInviteLink) {
				l.MaxClaims, l.ClaimCount = 1, 1
				l.AllowedEmail = &email
			})
			e.db.Create(&sqlitex.BetaMembership{ProgramId: l.ProgramId, UserId: "u1", InviteLinkId: l.Id, StartedAt: 1})
		}, status: 409, state: "already_member", msg: "You're already in this beta"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			key := "k"
			if tc.key != "" {
				key = ""
			}
			e := newEnv(t, key)
			e.user(t, "u1", email)
			if tc.setup != nil {
				e.setup(t, tc.setup)
			}
			token := tc.token
			if token == "" {
				token = "tok"
			}
			before := e.writes(t)

			code, body, _ := e.do(t, "POST", "/beta/invites/"+token+"/claim", "u1")
			if code != tc.status || body["code"] != tc.state || body["success"] != false {
				t.Fatalf("POST = %d %v", code, body)
			}
			if tc.msg != "" && body["message"] != tc.msg {
				t.Errorf("message = %v, want %q", body["message"], tc.msg)
			}
			if body["message"] == "" || strings.Contains(toJSON(body), "secret@example.com") {
				t.Errorf("body = %v", body)
			}
			gc, gbody, _ := e.do(t, "GET", "/beta/invites/"+token, "u1")
			if gc != 200 || gbody["state"] != tc.state || strings.Contains(toJSON(gbody), "secret@example.com") {
				t.Errorf("GET = %d %v", gc, gbody)
			}
			if after := e.writes(t); after != before {
				t.Errorf("refusals wrote: %d -> %d", before, after)
			}
		})
	}
}

func (e env) setup(t *testing.T, f func(env)) { t.Helper(); f(e) }

func toJSON(v any) string { b, _ := json.Marshal(v); return string(b) }

func TestClaimableThenAlreadyMember(t *testing.T) {
	e := newEnv(t, "k")
	e.user(t, "u1", "a@example.com")
	e.link(t, "tok", func(_ *sqlitex.BetaProgram, l *sqlitex.BetaInviteLink) { l.MaxClaims = 1 })

	code, body, _ := e.do(t, "GET", "/beta/invites/tok", "u1")
	if code != 200 || body["state"] != "claimable" || body["programName"] != "Alpha tok" || body["credits"] != float64(500) {
		t.Fatalf("GET = %d %v", code, body)
	}
	if e.writes(t) != 0 {
		t.Fatal("GET wrote")
	}
	code, body, _ = e.do(t, "POST", "/beta/invites/tok/claim", "u1")
	m, _ := body["membership"].(map[string]any)
	if code != 200 || body["creditsGranted"] != float64(500) || m["programName"] != "Alpha tok" {
		t.Fatalf("POST = %d %v", code, body)
	}
	code, body, _ = e.do(t, "POST", "/beta/invites/tok/claim", "u1")
	if code != 409 || body["code"] != "already_member" {
		t.Fatalf("second POST = %d %v", code, body)
	}
}

func TestDeletionRaceAndMissingUserMappings(t *testing.T) {
	e := newEnv(t, "k")
	e.user(t, "u1", "a@example.com")
	e.link(t, "tok", nil)
	e.db.Exec("INSERT INTO account_deletion_gates (user_id, state, started_at, updated_at) VALUES ('u1', 'in_progress', 1, 1)")
	code, body, hdr := e.do(t, "POST", "/beta/invites/tok/claim", "u1")
	if code != 503 || body["code"] != "deletion_in_progress" || hdr.Get("Retry-After") != "60" ||
		body["message"] != "Account deletion is in progress. Try again later." {
		t.Fatalf("deletion = %d %v %v", code, body, hdr)
	}
	code, body, _ = e.do(t, "POST", "/beta/invites/tok/claim", "ghost")
	if code != 401 || body["code"] != "user_not_found" || body["message"] != "User not found" {
		t.Fatalf("missing user = %d %v", code, body)
	}
	if e.writes(t) != 0 {
		t.Fatal("failed claims wrote")
	}
}
