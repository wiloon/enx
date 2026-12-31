package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"enx-api/account"

	"github.com/gin-gonic/gin"
)

func RegisterRegistrations(router gin.IRouter, registrations *account.Registrations) {
	router.POST("/start", func(c *gin.Context) {
		var input struct{ Provider, App string }
		if c.ShouldBindJSON(&input) != nil || strings.TrimSpace(input.Provider) == "" || strings.TrimSpace(input.App) == "" {
			registrationFailure(c, http.StatusBadRequest, "invalid_request", "Provide a registration provider and app.")
			return
		}
		start, handoff, err := registrations.Start(c.Request.Context(), input.Provider, input.App)
		switch {
		case errors.Is(err, account.ErrRegistrationProviderUnavailable):
			registrationFailure(c, http.StatusForbidden, "registration_provider_unavailable", "Registration is unavailable for this provider and app.")
		case err != nil:
			registrationFailure(c, http.StatusInternalServerError, "internal_error", "Could not start registration. Try again.")
		default:
			c.JSON(http.StatusOK, gin.H{"attempt": start.Attempt, "expires_at": start.ExpiresAt, "handoff": handoff})
		}
	})
}

func registrationFailure(c *gin.Context, status int, code, message string) {
	c.JSON(status, gin.H{"success": false, "code": code, "message": message})
}
