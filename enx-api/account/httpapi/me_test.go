package httpapi_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"enx-api/account/httpapi"
	"enx-api/beta"
	"enx-api/middleware"

	"github.com/gin-gonic/gin"
)

type fakeBeta struct {
	names []string
	err   error
}

func (f fakeBeta) ActiveProgramNames(context.Context, string) ([]string, error) {
	return f.names, f.err
}

func (f fakeBeta) MembershipsOf(context.Context, string) ([]beta.UserMembership, error) {
	return nil, nil
}

func profiles(m map[string]httpapi.Profile) httpapi.ProfileLookup {
	return func(id string) httpapi.Profile { return m[id] }
}

func getMe(h gin.HandlerFunc, userID, authSubject string) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/me", nil)
	if userID != "" {
		c.Set("user_id", userID)
	}
	c.Set("auth_subject", authSubject)
	h(c)
	return w
}

func newMe(b fakeBeta) gin.HandlerFunc {
	admins := middleware.NewAdminAllowlist([]string{"user_admin"})
	joined := time.Date(2026, 3, 4, 5, 6, 7, 0, time.UTC)
	return httpapi.GetMe(admins, profiles(map[string]httpapi.Profile{
		"u1": {ID: "u1", Name: "Ann", Email: "ann@example.com", AvatarURL: "https://img.clerk.com/ann.png", CreatedAt: joined, Status: "active"},
	}), b)
}

func decode(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body
}

func TestGetMeAuthAndAdminFlag(t *testing.T) {
	h := newMe(fakeBeta{})
	if w := getMe(h, "", ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("no user in context: status %d, want 401", w.Code)
	}
	if w := getMe(h, "u-missing", ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("unknown user: status %d, want 401", w.Code)
	}
	for _, tc := range []struct {
		subject string
		admin   bool
	}{{"user_admin", true}, {"user_other", false}} {
		w := getMe(h, "u1", tc.subject)
		body := decode(t, w)
		if w.Code != http.StatusOK || body["id"] != "u1" || body["email"] != "ann@example.com" || body["isAdmin"] != tc.admin {
			t.Fatalf("subject %s: status %d body %+v, want 200 with isAdmin %v", tc.subject, w.Code, body, tc.admin)
		}
	}
}

// #211: the account menu and /account read the join date and avatar from
// /api/me, never from the Clerk session; the Clerk user id stays out.
func TestGetMeReturnsJoinDateAndAvatarButNoClerkID(t *testing.T) {
	w := getMe(newMe(fakeBeta{}), "u1", "user_secret")
	body := decode(t, w)
	if w.Code != http.StatusOK || body["avatarUrl"] != "https://img.clerk.com/ann.png" || body["status"] != "active" || body["name"] != "Ann" {
		t.Fatalf("status %d body %+v, want 200 with the avatar URL", w.Code, body)
	}
	if body["createdAt"] != "2026-03-04T05:06:07Z" {
		t.Fatalf("createdAt = %v, want 2026-03-04T05:06:07Z", body["createdAt"])
	}
	if strings.Contains(w.Body.String(), "user_secret") {
		t.Fatalf("body carries the Clerk user id: %s", w.Body.String())
	}
}

// ADR-102: the active beta program names, and [] (not null) when there are none.
func TestGetMeCarriesActiveBetaProgramNames(t *testing.T) {
	body := decode(t, getMe(newMe(fakeBeta{names: []string{"Alpha", "Spring"}}), "u1", "x"))
	if got, _ := json.Marshal(body["betaPrograms"]); string(got) != `["Alpha","Spring"]` {
		t.Fatalf("betaPrograms = %s", got)
	}
	w := getMe(newMe(fakeBeta{}), "u1", "x")
	if !strings.Contains(w.Body.String(), `"betaPrograms":[]`) {
		t.Fatalf("body %s, want an empty betaPrograms array", w.Body.String())
	}
}

func TestGetMeFailsWithAnEnglishErrorWhenTheBetaLookupFails(t *testing.T) {
	w := getMe(newMe(fakeBeta{err: errors.New("db down")}), "u1", "x")
	body := decode(t, w)
	if w.Code != http.StatusInternalServerError || body["message"] != "Failed to load account" {
		t.Fatalf("status %d body %+v, want 500 with an English message", w.Code, body)
	}
}
