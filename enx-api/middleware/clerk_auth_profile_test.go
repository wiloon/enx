package middleware

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/account/adapters"
	"enx-api/utils/logger"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
)

func newUsersDB(t *testing.T) {
	t.Helper()
	db := sqlitextest.OpenMemory(t, &sqlitex.User{})
	prev := sqlitex.DB
	sqlitex.DB = db
	t.Cleanup(func() { sqlitex.DB = prev })
}

// testSignIn is the production sign-in over the test database in sqlitex.DB.
func testSignIn() SignInFunc {
	return account.NewSignIn(adapters.NewUsers(sqlitex.DB, nil), 0, nil, time.Now).SignIn
}

// A provisioning failure answers 500 with the existing body, and the request
// goes no further.
func TestClerkAuth_ProvisioningFailureAnswers500(t *testing.T) {
	env, cfg := testClerkEnv(t)
	token := env.SignSessionToken(t, jwt.MapClaims{"sub": "user_boom", "email": "boom@example.com"})
	obs := &recordedAuth{}
	c, w := bearerContext(token)
	failing := func(context.Context, string, account.AuthProfile) (account.User, error) {
		return account.User{}, errors.New("db down")
	}

	ClerkAuth(cfg, failing, obs)(c)

	if w.Code != http.StatusInternalServerError || strings.TrimSpace(w.Body.String()) != `{"error":"internal server error"}` {
		t.Fatalf("got %d %s, want 500 internal server error", w.Code, w.Body.String())
	}
	if !c.IsAborted() {
		t.Fatal("the request went on")
	}
}

// A verified token puts the local user id and the auth subject on the request.
func TestClerkAuth_PutsTheLocalIDAndSubjectOnTheRequest(t *testing.T) {
	newUsersDB(t)
	env, cfg := testClerkEnv(t)
	token := env.SignSessionToken(t, jwt.MapClaims{"sub": "user_ctx", "email": "ctx@example.com"})
	c, _ := bearerContext(token)

	ClerkAuth(cfg, testSignIn(), nil)(c)

	var u sqlitex.User
	if err := sqlitex.DB.First(&u, "auth_subject = ?", "user_ctx").Error; err != nil {
		t.Fatal(err)
	}
	if c.GetString("user_id") != u.Id || c.GetString("auth_subject") != "user_ctx" || c.IsAborted() {
		t.Fatalf("user_id=%q auth_subject=%q aborted=%v, want %q and user_ctx", c.GetString("user_id"), c.GetString("auth_subject"), c.IsAborted(), u.Id)
	}
}

// bearerContext is a GET /api/me test context carrying the bearer token.
func bearerContext(token string) (*gin.Context, *httptest.ResponseRecorder) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/me", nil)
	c.Request.Header.Set("Authorization", "Bearer "+token)
	return c, w
}

// expectRefused asserts a 403 with the code and message, an aborted request
// and code as the one recorded outcome.
func expectRefused(t *testing.T, w *httptest.ResponseRecorder, c *gin.Context, obs *recordedAuth, code, message string) {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusForbidden || body["success"] != false || body["code"] != code || body["message"] != message {
		t.Fatalf("status %d body %+v, want 403 %s", w.Code, body, code)
	}
	if !c.IsAborted() {
		t.Fatal("request was not aborted")
	}
	if len(obs.outcomes) != 1 || obs.outcomes[0] != code {
		t.Fatalf("outcomes %v, want [%s]", obs.outcomes, code)
	}
}

func countUsers(t *testing.T) int64 {
	t.Helper()
	var n int64
	if err := sqlitex.DB.Model(&sqlitex.User{}).Count(&n).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

// ADR-015 2026-10-20 note §3: a token for an unknown user without an email
// is refused with 403 email_required (not 401, which clients read as an
// expired session), creates no user, is logged and has its own outcome.
func TestClerkAuth_NewUserWithoutEmailIsRefused(t *testing.T) {
	newUsersDB(t)
	env, cfg := testClerkEnv(t)
	core, logs := observer.New(zap.DebugLevel)
	t.Cleanup(logger.Swap(zap.New(core).Sugar()))
	token := env.SignSessionToken(t, jwt.MapClaims{"sub": "user_noemail", "name": "No Email"})

	obs := &recordedAuth{}
	c, w := bearerContext(token)
	ClerkAuth(cfg, testSignIn(), obs)(c)

	expectRefused(t, w, c, obs, "email_required", "Your account has no email address. Please contact support.")
	if n := countUsers(t); n != 0 {
		t.Fatalf("%d users created, want none", n)
	}
	errs := logs.FilterLevelExact(zap.ErrorLevel).All()
	if len(errs) != 1 || !strings.Contains(errs[0].Message, "user_noemail") {
		t.Fatalf("error logs %+v, want one naming the Clerk user id", errs)
	}
}

func TestClerkAuth_ExistingUserWithoutEmailClaimGetsThrough(t *testing.T) {
	newUsersDB(t)
	env, cfg := testClerkEnv(t)
	if err := sqlitex.DB.Create(&sqlitex.User{Id: "u1", AuthSubject: "user_known", Name: "Known", Email: "known@example.com", Status: "active"}).Error; err != nil {
		t.Fatal(err)
	}
	token := env.SignSessionToken(t, jwt.MapClaims{"sub": "user_known"})

	w := runClerkAuth(t, cfg, "Bearer "+token)

	if w.Code != http.StatusOK {
		t.Fatalf("status %d body %s, want the request let through", w.Code, w.Body.String())
	}
	var u sqlitex.User
	if err := sqlitex.DB.First(&u, "id = ?", "u1").Error; err != nil || u.Email != "known@example.com" {
		t.Fatalf("stored user %+v (%v), want the email kept", u, err)
	}
}

// ADR-062 Decision 5: a token minted before the Clerk ban (or after a failed
// one) still reaches the API, which refuses the disabled account itself.
func TestClerkAuth_DisabledUserIsRefusedWithAccountDisabled(t *testing.T) {
	newUsersDB(t)
	env, cfg := testClerkEnv(t)
	if err := sqlitex.DB.Create(&sqlitex.User{Id: "u1", AuthSubject: "user_off", Email: "off@example.com", Status: "disabled"}).Error; err != nil {
		t.Fatal(err)
	}
	token := env.SignSessionToken(t, jwt.MapClaims{"sub": "user_off", "email": "off@example.com"})

	obs := &recordedAuth{}
	c, w := bearerContext(token)
	ClerkAuth(cfg, testSignIn(), obs)(c)

	expectRefused(t, w, c, obs, "account_disabled", "This account has been disabled.")
}

// The image_url claim (ADR-015 2026-10-20 note §1) lands in users.avatar_url.
func TestClerkAuth_StoresTheImageURLClaim(t *testing.T) {
	newUsersDB(t)
	env, cfg := testClerkEnv(t)
	token := env.SignSessionToken(t, jwt.MapClaims{
		"sub": "user_avatar", "email": "avatar@example.com", "name": "Ava", "image_url": "https://img.clerk.com/ava.png",
	})

	if w := runClerkAuth(t, cfg, "Bearer "+token); w.Code != http.StatusOK {
		t.Fatalf("status %d body %s, want 200", w.Code, w.Body.String())
	}
	var u sqlitex.User
	if err := sqlitex.DB.First(&u, "auth_subject = ?", "user_avatar").Error; err != nil || u.AvatarUrl != "https://img.clerk.com/ava.png" {
		t.Fatalf("stored user %+v (%v), want the avatar URL", u, err)
	}
}
