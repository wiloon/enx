// Package httpapi serves the current account's HTTP view (ADR-078).
package httpapi

import (
	"context"
	"net/http"
	"time"

	"enx-api/beta"
	"enx-api/middleware"
	"enx-api/platform/httpjson"
	"enx-api/platform/logger"

	"github.com/gin-gonic/gin"
)

// Profile is the stored account fields GET /api/me shows. An empty ID means
// there is no such account.
type Profile struct {
	ID        string
	Name      string
	Email     string
	AvatarURL string
	CreatedAt time.Time
	Status    string
}

// ProfileLookup finds an account's profile by user id.
type ProfileLookup func(userID string) Profile

// BetaPrograms answers which beta programs a user is in now (ADR-102) and the
// user's whole membership history, newest first (ADR-123).
type BetaPrograms interface {
	ActiveProgramNames(ctx context.Context, userID string) ([]string, error)
	MembershipsOf(ctx context.Context, userID string) ([]beta.UserMembership, error)
}

// betaMembershipJSON is one item of betaMemberships; the nullable fields
// marshal as null.
type betaMembershipJSON struct {
	Program       string  `json:"program"`
	StartedAt     string  `json:"startedAt"`
	EndedAt       *string `json:"endedAt"`
	EndReason     *string `json:"endReason"`
	ProgramEndsAt *string `json:"programEndsAt"`
}

func rfc3339Ptr(t *time.Time) *string {
	if t == nil {
		return nil
	}
	s := t.UTC().Format(time.RFC3339)
	return &s
}

func betaMembershipsJSON(rows []beta.UserMembership) []betaMembershipJSON {
	out := make([]betaMembershipJSON, len(rows))
	for i, m := range rows {
		item := betaMembershipJSON{
			Program: m.Program, StartedAt: m.StartedAt.UTC().Format(time.RFC3339),
			EndedAt: rfc3339Ptr(m.EndedAt), ProgramEndsAt: rfc3339Ptr(m.ProgramEndsAt),
		}
		if m.EndedAt != nil {
			reason := m.EndReason
			item.EndReason = &reason
		}
		out[i] = item
	}
	return out
}

// GetMe returns the current user's public fields including status. isAdmin
// reflects the ADMIN_AUTH_SUBJECTS allowlist (ADR-021) and is the only
// signal enx-ui uses to decide whether to render the admin navigation; the
// allowlist itself stays server-side. betaPrograms lists the names of the
// beta programs the user is in now.
func GetMe(admins middleware.AdminAllowlist, profiles ProfileLookup, betas BetaPrograms) gin.HandlerFunc {
	return func(c *gin.Context) {
		userID, ok := middleware.RequireUserID(c, "Unauthorized")
		if !ok {
			return
		}
		user := profiles(userID)
		if user.ID == "" {
			httpjson.Fail(c, http.StatusUnauthorized, "User not found")
			return
		}
		programs, err := betas.ActiveProgramNames(c.Request.Context(), userID)
		if err != nil {
			logger.Errorf("me: beta programs of %s: %v", userID, err)
			httpjson.Fail(c, http.StatusInternalServerError, "Failed to load account")
			return
		}
		if programs == nil {
			programs = []string{}
		}
		memberships, err := betas.MembershipsOf(c.Request.Context(), userID)
		if err != nil {
			logger.Errorf("me: beta memberships of %s: %v", userID, err)
			httpjson.Fail(c, http.StatusInternalServerError, "Failed to load account")
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"id":              user.ID,
			"name":            user.Name,
			"email":           user.Email,
			"avatarUrl":       user.AvatarURL,
			"createdAt":       user.CreatedAt.UTC().Format(time.RFC3339),
			"status":          user.Status,
			"isAdmin":         admins.Contains(c.GetString("auth_subject")),
			"betaPrograms":    programs,
			"betaMemberships": betaMembershipsJSON(memberships),
		})
	}
}
