package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"enx-api/account"

	"github.com/gin-gonic/gin"
)

func RegisterRegistrations(router gin.IRouter, registrations *account.Registrations, redeem func(context.Context, string, string) (string, error)) {
	router.POST("", func(c *gin.Context) {
		var input struct{ Provider, Evidence string }
		if !registrationJSON(c, &input) || strings.TrimSpace(input.Provider) == "" || strings.TrimSpace(input.Evidence) == "" {
			registrationFailure(c, http.StatusBadRequest, "invalid_request", "Provide a registration provider and evidence.")
			return
		}
		id, err := redeem(c.Request.Context(), input.Provider, input.Evidence)
		switch {
		case errors.Is(err, account.ErrRegistrationInvalid):
			registrationFailure(c, http.StatusForbidden, "registration_evidence_invalid", "Registration evidence is invalid. Restart registration.")
		case errors.Is(err, account.ErrRegistrationAccountDisabled):
			registrationFailure(c, http.StatusForbidden, "account_disabled", "This account has been disabled.")
		case errors.Is(err, account.ErrNoEmail):
			registrationFailure(c, http.StatusForbidden, "email_required", "Your account has no email address. Please contact support.")
		case err != nil:
			registrationFailure(c, http.StatusInternalServerError, "internal_error", "Could not finish registration. Retry the same request.")
		default:
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusOK, gin.H{"id": id})
		}
	})
	router.POST("/start", func(c *gin.Context) {
		var input struct{ Provider, App string }
		if !registrationJSON(c, &input) || strings.TrimSpace(input.Provider) == "" || strings.TrimSpace(input.App) == "" {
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
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusOK, gin.H{"attempt": start.Attempt, "expires_at": start.ExpiresAt, "handoff": handoff})
		}
	})
	router.POST("/confirm", func(c *gin.Context) {
		var input struct {
			Attempt, Confirmation string
			Confirm               bool
		}
		if !registrationJSON(c, &input) || !input.Confirm || strings.TrimSpace(input.Attempt) == "" || strings.TrimSpace(input.Confirmation) == "" {
			registrationFailure(c, http.StatusBadRequest, "invalid_request", "Provide the attempt and confirmation credential, and explicitly confirm registration.")
			return
		}
		result, err := registrations.Confirm(c.Request.Context(), input.Attempt, input.Confirmation)
		switch {
		case errors.Is(err, account.ErrRegistrationInvalid):
			registrationFailure(c, http.StatusForbidden, "registration_confirmation_invalid", "Registration confirmation is invalid. Restart registration.")
		case err != nil:
			registrationFailure(c, http.StatusInternalServerError, "internal_error", "Could not confirm registration. Retry the same request.")
		default:
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusOK, gin.H{"evidence": result.Value, "expires_at": result.ExpiresAt})
		}
	})
}

func registrationJSON(c *gin.Context, input any) bool {
	decoder := json.NewDecoder(c.Request.Body)
	return decoder.Decode(input) == nil && decoder.Decode(new(json.RawMessage)) == io.EOF
}

func registrationFailure(c *gin.Context, status int, code, message string) {
	c.JSON(status, gin.H{"success": false, "code": code, "message": message})
}
