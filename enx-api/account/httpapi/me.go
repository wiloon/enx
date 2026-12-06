// Package httpapi serves the current account's HTTP view (ADR-078).
package httpapi

import (
	"context"
	"net/http"
	"time"

	"enx-api/middleware"
	"enx-api/platform/httpjson"
	"enx-api/utils/logger"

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

// BetaPrograms answers which beta programs a user is in now (ADR-102).
type BetaPrograms interface {
	ActiveProgramNames(ctx context.Context, userID string) ([]string, error)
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
		c.JSON(http.StatusOK, gin.H{
			"id":           user.ID,
			"name":         user.Name,
			"email":        user.Email,
			"avatarUrl":    user.AvatarURL,
			"createdAt":    user.CreatedAt.UTC().Format(time.RFC3339),
			"status":       user.Status,
			"isAdmin":      admins.Contains(c.GetString("auth_subject")),
			"betaPrograms": programs,
		})
	}
}
