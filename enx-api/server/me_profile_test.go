package server

import (
	"net/http"
	"testing"
)

// GET /api/me, wired through the router, answers the profile fields stored on
// the local user row.
func TestE2E_MeAnswersTheStoredProfile(t *testing.T) {
	e := newAccountEnv(t)
	token := e.sign(nonAdminSub, accountPlainEmail)
	if code, _ := doJSON(t, http.MethodGet, e.base+"/api/me", token); code != http.StatusOK {
		t.Fatalf("first GET /api/me: %d", code)
	}
	userID := e.userID(t, nonAdminSub)
	if err := e.db.Exec("UPDATE users SET name = ?, avatar_url = ?, created_at = ? WHERE id = ?",
		"Pat Doe", "https://img.example/pat.png", "2026-03-04 05:06:07", userID).Error; err != nil {
		t.Fatal(err)
	}

	code, body := doJSON(t, http.MethodGet, e.base+"/api/me", token)

	if code != http.StatusOK || body["id"] != userID || body["name"] != "Pat Doe" || body["email"] != accountPlainEmail ||
		body["avatarUrl"] != "https://img.example/pat.png" || body["createdAt"] != "2026-03-04T05:06:07Z" || body["status"] != "active" {
		t.Fatalf("GET /api/me = %d %+v, want the stored profile", code, body)
	}
}
