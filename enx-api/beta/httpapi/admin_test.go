package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/beta"
	"enx-api/beta/adapters"
	"enx-api/beta/httpapi"
	"enx-api/billing/creditledger"
	"enx-api/handlers"
	"enx-api/middleware"
	"enx-api/repo"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type adminEnv struct {
	db     *gorm.DB
	router *gin.Engine
	clock  *time.Time
	logs   *bytes.Buffer
}

// newAdminEnv wires the admin, invite and credit-history handlers over the
// real stores. The caller is an admin when X-Admin is "1".
func newAdminEnv(t *testing.T) adminEnv {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := sqlitextest.Open(t)
	clock := at
	now := func() time.Time { return clock }
	svc := beta.NewService(adapters.NewStore(db, account.NewEmailHMAC("key")), 1000, now)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("user_id", c.GetHeader("X-User"))
		if c.GetHeader("X-Admin") == "1" {
			c.Set("auth_subject", "admin_sub")
		}
	})
	httpapi.NewHandler(svc).Register(r)
	r.GET("/history", handlers.NewCreditHistoryHandler(creditledger.NewReader(repo.CreditLedger{})).List)
	g := r.Group("/admin")
	g.Use(middleware.NewAdminAllowlist([]string{"admin_sub"}).Require())
	httpapi.NewAdminHandler(beta.NewAdmin(adapters.NewAdminStore(db), now)).Register(g)

	logs := &bytes.Buffer{}
	log.SetOutput(logs)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	return adminEnv{db: db, router: r, clock: &clock, logs: logs}
}

func (e adminEnv) call(t *testing.T, method, path, user string, admin bool, body any) (int, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-User", user)
	if admin {
		req.Header.Set("X-Admin", "1")
	}
	w := httptest.NewRecorder()
	e.router.ServeHTTP(w, req)
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("%s %s: body %q: %v", method, path, w.Body.String(), err)
	}
	return w.Code, out
}

func (e adminEnv) admin(t *testing.T, method, path string, body any) (int, map[string]any) {
	t.Helper()
	return e.call(t, method, path, "admin", true, body)
}

func (e adminEnv) account(t *testing.T, id, email string) {
	t.Helper()
	if err := e.db.Create(&sqlitex.User{Id: id, AuthSubject: "sub_" + id, Email: email, Status: "active", CreatedAt: at}).Error; err != nil {
		t.Fatal(err)
	}
}

func obj(t *testing.T, m map[string]any, key string) map[string]any {
	t.Helper()
	v, ok := m[key].(map[string]any)
	if !ok {
		t.Fatalf("%q in %v is not an object", key, m)
	}
	return v
}

func (e adminEnv) newProgramAndLink(t *testing.T, maxClaims int) (programID int, linkID int, token string) {
	t.Helper()
	code, body := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": " Spring beta "})
	if code != 200 || obj(t, body, "program")["name"] != "Spring beta" {
		t.Fatalf("create program = %d %v", code, body)
	}
	programID = int(obj(t, body, "program")["id"].(float64))
	code, body = e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/links", programID), map[string]any{"max_claims": maxClaims})
	if code != 200 {
		t.Fatalf("create link = %d %v", code, body)
	}
	link := obj(t, body, "link")
	return programID, int(link["id"].(float64)), link["token"].(string)
}

func TestAdminProgramLifecycleKeepsCreditsAndHistory(t *testing.T) {
	e := newAdminEnv(t)
	e.account(t, "u1", "u1@example.com")
	e.account(t, "u2", "u2@example.com")
	programID, linkID, token := e.newProgramAndLink(t, 5)
	if len(token) < 22 {
		t.Fatalf("token %q has fewer than 128 bits", token)
	}

	code, body := e.admin(t, "GET", fmt.Sprintf("/admin/beta/programs/%d/links", programID), nil)
	links := body["links"].([]any)
	if code != 200 || len(links) != 1 || links[0].(map[string]any)["token"] != token || links[0].(map[string]any)["state"] != "active" {
		t.Fatalf("list links = %d %v", code, body)
	}

	listProgram := func() map[string]any {
		code, body := e.admin(t, "GET", "/admin/beta/programs", nil)
		progs, _ := body["programs"].([]any)
		if code != 200 || len(progs) != 1 {
			t.Fatalf("list programs = %d %v", code, body)
		}
		return progs[0].(map[string]any)
	}
	if p := listProgram(); p["id"] != float64(programID) || p["name"] != "Spring beta" || p["ended_at"] != nil {
		t.Fatalf("program before end = %v", p)
	}

	for _, u := range []string{"u1", "u2"} {
		if code, body := e.call(t, "POST", "/beta/invites/"+token+"/claim", u, false, nil); code != 200 {
			t.Fatalf("claim by %s = %d %v", u, code, body)
		}
	}
	code, body = e.admin(t, "GET", fmt.Sprintf("/admin/beta/programs/%d/members", programID), nil)
	if l := listLink(t, e, programID); l["claim_count"] != float64(2) || l["max_claims"] != float64(5) {
		t.Fatalf("link counts = %v", l)
	}
	members := body["members"].([]any)
	if code != 200 || len(members) != 2 || members[0].(map[string]any)["email"] != "u1@example.com" {
		t.Fatalf("list members = %d %v", code, body)
	}
	var u1 sqlitex.BetaMembership
	e.db.Where("user_id = ?", "u1").First(&u1)

	// Remove u1, then again later: the first timestamp and reason stay.
	removeAt := at.Add(time.Hour)
	*e.clock = removeAt
	path := fmt.Sprintf("/admin/beta/members/%d/remove", u1.Id)
	if code, body := e.admin(t, "POST", path, nil); code != 200 || obj(t, body, "member")["end_reason"] != "removed" {
		t.Fatalf("remove = %d %v", code, body)
	}
	*e.clock = at.Add(2 * time.Hour)
	if code, _ := e.admin(t, "POST", path, nil); code != 200 {
		t.Fatalf("repeat remove = %d", code)
	}
	e.db.Where("user_id = ?", "u1").First(&u1)
	if u1.EndedAt == nil || *u1.EndedAt != removeAt.UnixMilli() || *u1.EndReason != "removed" {
		t.Fatalf("u1 after repeat remove = %+v", u1)
	}

	// End the program, then again: u2 ends as program_ended once; u1 stays removed.
	endAt := at.Add(3 * time.Hour)
	*e.clock = endAt
	endPath := fmt.Sprintf("/admin/beta/programs/%d/end", programID)
	if code, body := e.admin(t, "POST", endPath, nil); code != 200 || obj(t, body, "program")["ended_at"] == nil {
		t.Fatalf("end = %d %v", code, body)
	}
	*e.clock = at.Add(4 * time.Hour)
	if code, _ := e.admin(t, "POST", endPath, nil); code != 200 {
		t.Fatalf("repeat end = %d", code)
	}
	if p := listProgram(); p["ended_at"] != float64(endAt.UnixMilli()) {
		t.Fatalf("program after repeat end = %v", p)
	}
	var program sqlitex.BetaProgram
	e.db.First(&program, programID)
	var u2 sqlitex.BetaMembership
	e.db.Where("user_id = ?", "u2").First(&u2)
	e.db.Where("user_id = ?", "u1").First(&u1)
	if *program.EndedAt != endAt.UnixMilli() || *u2.EndedAt != endAt.UnixMilli() || *u2.EndReason != "program_ended" ||
		*u1.EndedAt != removeAt.UnixMilli() || *u1.EndReason != "removed" {
		t.Fatalf("after end: program=%+v u1=%+v u2=%+v", program, u1, u2)
	}

	// Links are unusable, new links are refused, credits stay.
	if code, body := e.call(t, "GET", "/beta/invites/"+token, "u2", false, nil); code != 200 || body["state"] != "program_ended" {
		t.Fatalf("invite after end = %d %v", code, body)
	}
	_, body = e.admin(t, "GET", fmt.Sprintf("/admin/beta/programs/%d/links", programID), nil)
	if body["links"].([]any)[0].(map[string]any)["state"] != "program_ended" {
		t.Fatalf("link state after end = %v", body)
	}
	code, body = e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/links", programID), map[string]any{"max_claims": 1})
	if code != 400 || body["message"] == "" {
		t.Fatalf("link under ended program = %d %v", code, body)
	}
	for _, u := range []string{"u1", "u2"} {
		var acct sqlitex.CreditAccount
		e.db.First(&acct, "user_id = ?", u)
		if acct.TopupBalance != 1000 {
			t.Errorf("%s top-up balance = %d, want the credits kept", u, acct.TopupBalance)
		}
	}
	_ = linkID

	logs := e.logs.String()
	for _, want := range []string{"action=create_program", "action=create_link", "action=remove_member", "action=end_program", "admin=admin"} {
		if !strings.Contains(logs, want) {
			t.Errorf("audit log lacks %q:\n%s", want, logs)
		}
	}
	if strings.Contains(logs, token) || strings.Contains(logs, "example.com") {
		t.Errorf("audit log leaks a token or email:\n%s", logs)
	}
}

func listLink(t *testing.T, e adminEnv, programID int) map[string]any {
	t.Helper()
	_, body := e.admin(t, "GET", fmt.Sprintf("/admin/beta/programs/%d/links", programID), nil)
	return body["links"].([]any)[0].(map[string]any)
}

func TestAdminRevokeLinkIsIdempotent(t *testing.T) {
	e := newAdminEnv(t)
	_, linkID, token := e.newProgramAndLink(t, 1)
	path := fmt.Sprintf("/admin/beta/links/%d/revoke", linkID)
	if code, body := e.admin(t, "POST", path, nil); code != 200 || obj(t, body, "link")["state"] != "revoked" {
		t.Fatalf("revoke = %d %v", code, body)
	}
	first := at.UnixMilli()
	*e.clock = at.Add(time.Hour)
	if code, body := e.admin(t, "POST", path, nil); code != 200 || obj(t, body, "link")["revoked_at"] != float64(first) {
		t.Fatalf("repeat revoke = %d %v", code, body)
	}
	e.account(t, "u1", "u1@example.com")
	if code, body := e.call(t, "GET", "/beta/invites/"+token, "u1", false, nil); code != 200 || body["state"] != "revoked" {
		t.Fatalf("invite = %d %v", code, body)
	}
}

func TestAdminCreateLinkValidation(t *testing.T) {
	e := newAdminEnv(t)
	code, body := e.admin(t, "POST", "/admin/beta/programs", map[string]any{"name": "P"})
	if code != 200 {
		t.Fatal(code, body)
	}
	path := fmt.Sprintf("/admin/beta/programs/%d/links", int(obj(t, body, "program")["id"].(float64)))
	for name, req := range map[string]map[string]any{
		"zero claims":     {"max_claims": 0},
		"too many claims": {"max_claims": 1001},
		"bad email":       {"max_claims": 1, "allowed_email": "not-an-email"},
		"two addresses":   {"max_claims": 1, "allowed_email": "a@example.com, b@example.com"},
		"display name":    {"max_claims": 1, "allowed_email": "A <a@example.com>"},
		"expires now":     {"max_claims": 1, "expires_at": at.UnixMilli()},
		"expires in past": {"max_claims": 1, "expires_at": at.Add(-time.Minute).UnixMilli()},
	} {
		code, body := e.admin(t, "POST", path, req)
		if code != 400 || body["message"] == nil || body["message"] == "" {
			t.Errorf("%s: %d %v, want 400 with a message", name, code, body)
		}
	}
	if code, body := e.admin(t, "POST", path, map[string]any{"max_claims": 1000, "allowed_email": " A@Example.com ", "expires_at": at.Add(time.Minute).UnixMilli()}); code != 200 ||
		obj(t, body, "link")["allowed_email"] != "A@Example.com" {
		t.Errorf("valid link = %d %v", code, body)
	}
	if code, _ := e.admin(t, "POST", "/admin/beta/programs/999/links", map[string]any{"max_claims": 1}); code != 404 {
		t.Errorf("link under a missing program = %d, want 404", code)
	}
	var n int64
	e.db.Model(&sqlitex.BetaInviteLink{}).Count(&n)
	if n != 1 {
		t.Errorf("%d links stored, want only the valid one", n)
	}
}

func TestAdminRoutesRequireAnAdmin(t *testing.T) {
	e := newAdminEnv(t)
	for _, route := range []struct{ method, path string }{
		{"GET", "/admin/beta/programs"},
		{"POST", "/admin/beta/programs"},
		{"POST", "/admin/beta/programs/1/end"},
		{"GET", "/admin/beta/programs/1/links"},
		{"POST", "/admin/beta/programs/1/links"},
		{"POST", "/admin/beta/links/1/revoke"},
		{"GET", "/admin/beta/programs/1/members"},
		{"POST", "/admin/beta/members/1/remove"},
	} {
		if code, _ := e.call(t, route.method, route.path, "u1", false, map[string]any{"name": "x", "max_claims": 1}); code != 403 {
			t.Errorf("%s %s as a non-admin = %d, want 403", route.method, route.path, code)
		}
	}
	var n int64
	e.db.Model(&sqlitex.BetaProgram{}).Count(&n)
	if n != 0 {
		t.Errorf("%d programs written by a non-admin", n)
	}
}

func TestBetaGrantInTheAdminTimelineAndUserHistory(t *testing.T) {
	e := newAdminEnv(t)
	e.account(t, "u1", "u1@example.com")
	_, _, token := e.newProgramAndLink(t, 1)
	if code, body := e.call(t, "POST", "/beta/invites/"+token+"/claim", "u1", false, nil); code != 200 {
		t.Fatalf("claim = %d %v", code, body)
	}

	page, err := creditledger.NewReader(repo.CreditLedger{}).Page(context.Background(), "u1", "", "", 10)
	if err != nil || len(page.Entries) != 1 {
		t.Fatalf("timeline = %+v, %v", page, err)
	}
	if got := page.Entries[0]; got.Source != creditledger.SourceBeta || got.Note != "Spring beta" || got.Type != "GRANT_BETA" {
		t.Fatalf("timeline entry = %+v, want source beta with the program note", got)
	}

	code, body := e.call(t, "GET", "/history", "u1", false, nil)
	rows, _ := body["transactions"].([]any)
	if code != 200 || len(rows) != 1 {
		t.Fatalf("history = %d %v", code, body)
	}
	row := rows[0].(map[string]any)
	if row["type"] != "GRANT_BETA" || row["amount"] != float64(1000) {
		t.Fatalf("history row = %v", row)
	}
	if _, has := row["note"]; has {
		t.Fatalf("history row %v exposes the admin-only note", row)
	}
}
