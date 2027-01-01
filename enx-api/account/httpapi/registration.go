package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"enx-api/account"
	"enx-api/account/adapters"

	"github.com/gin-gonic/gin"
)

func RegisterRegistrations(router gin.IRouter, registrations *account.Registrations, redeem func(context.Context, string, string) (string, error), logto *adapters.LogtoRegistration, clerk *adapters.ClerkRegistration, websiteSubject func(string, string) string) {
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
		case errors.Is(err, account.ErrWeChatIdentityRequired):
			registrationFailure(c, http.StatusForbidden, "wechat_identity_required", "A verified WeChat identity is required.")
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
		var input struct {
			Provider, App string
			ReturnTo      string `json:"return_to"`
		}
		if !registrationJSON(c, &input) || strings.TrimSpace(input.Provider) == "" || strings.TrimSpace(input.App) == "" {
			registrationFailure(c, http.StatusBadRequest, "invalid_request", "Provide a registration provider and app.")
			return
		}
		var website string
		switch {
		case logto != nil && input.Provider == "logto":
			website = logto.WebsiteOrigin()
		case clerk != nil && input.Provider == "clerk":
			website = clerk.WebsiteOrigin()
		}
		if website != "" && (input.App != "web" || c.GetHeader("Origin") != website) {
			registrationFailure(c, http.StatusForbidden, "registration_provider_unavailable", "Registration is unavailable for this provider and app.")
			return
		}
		var returnTo string
		if clerk != nil && input.Provider == "clerk" {
			returnTo = input.ReturnTo
			if returnTo == "" {
				returnTo = "/sign-up"
			}
			if !clerkReturnAllowed(returnTo) {
				registrationFailure(c, http.StatusBadRequest, "invalid_request", "Choose an allowed registration return page.")
				return
			}
		}
		start, handoff, err := registrations.Start(c.Request.Context(), input.Provider, input.App, returnTo)
		switch {
		case errors.Is(err, account.ErrRegistrationProviderUnavailable):
			registrationFailure(c, http.StatusForbidden, "registration_provider_unavailable", "Registration is unavailable for this provider and app.")
		case err != nil:
			registrationFailure(c, http.StatusInternalServerError, "internal_error", "Could not start registration. Try again.")
		default:
			c.Header("Cache-Control", "no-store")
			if website != "" {
				http.SetCookie(c.Writer, &http.Cookie{
					Name: registrationCookie(start.Attempt), Value: start.Correlation, Path: "/",
					Expires: time.Unix(start.ExpiresAt, 0), Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode,
					MaxAge: int(start.ExpiresAt - time.Now().Unix()),
				})
			}
			c.JSON(http.StatusOK, gin.H{"attempt": start.Attempt, "expires_at": start.ExpiresAt, "handoff": handoff})
		}
	})
	if logto != nil {
		registerLogtoReturn(router, registrations, logto)
	}
	if clerk != nil {
		registerClerkReturn(router, registrations, clerk, websiteSubject)
	}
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

func registrationCookie(attempt string) string { return "__Host-enx-registration-" + attempt }

func registrationBrowser(website, attemptParam string, handle func(*gin.Context, string, string) bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		registrationReturnHeaders(c)
		origin := c.GetHeader("Origin")
		site := c.GetHeader("Sec-Fetch-Site")
		crossOrigin := site == "cross-site" || site == "same-site"
		navigation := c.GetHeader("Sec-Fetch-Mode") == "navigate" && c.GetHeader("Sec-Fetch-Dest") == "document"
		id, _, _ := strings.Cut(c.Query(attemptParam), ".")
		cookie, err := c.Request.Cookie(registrationCookie(id))
		if (origin == "" || origin == website) && (!crossOrigin || navigation) &&
			id != "" && (attemptParam != "attempt" || id == c.Query("attempt")) && err == nil && cookie.Value != "" && handle(c, id, cookie.Value) {
			return
		}
		registrationFailure(c, http.StatusForbidden, "registration_confirmation_invalid", "Registration confirmation is invalid. Restart registration.")
	}
}

func registrationReturnHeaders(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Header("Referrer-Policy", "no-referrer")
}

func registerLogtoReturn(router gin.IRouter, registrations *account.Registrations, logto *adapters.LogtoRegistration) {
	router.GET("/logto/callback", registrationBrowser(logto.WebsiteOrigin(), "state", func(c *gin.Context, id, correlation string) bool {
		if c.Query("error") != "" || logto.Complete(c.Request.Context(), registrations, id, correlation, c.Query("state"), c.Query("code")) != nil {
			return false
		}
		location := logto.WebsiteOrigin() + adapters.LogtoRegistrationPath + "/completion?attempt=" + url.QueryEscape(id)
		c.Redirect(http.StatusSeeOther, location)
		return true
	}))
	router.GET("/logto/completion", registrationBrowser(logto.WebsiteOrigin(), "attempt", func(c *gin.Context, id, correlation string) bool {
		attempt, err := logto.Return(c.Request.Context(), registrations, id, correlation)
		if err != nil || attempt.Confirmation == "" {
			return false
		}
		c.JSON(http.StatusOK, gin.H{
			"attempt": id, "subject": attempt.Identity.Subject, "confirmation": attempt.Confirmation, "expires_at": attempt.ExpiresAt,
		})
		return true
	}))
}

var clerkInviteReturn = regexp.MustCompile(`^/invite/[A-Za-z0-9_-]{1,128}$`)

func clerkReturnAllowed(path string) bool {
	return path == "/sign-up" || path == "/extension/connected" || clerkInviteReturn.MatchString(path)
}

func registerClerkReturn(router gin.IRouter, registrations *account.Registrations, clerk *adapters.ClerkRegistration, websiteSubject func(string, string) string) {
	website := clerk.WebsiteOrigin()
	router.GET("/clerk/callback", registrationBrowser(website, "state", func(c *gin.Context, id, correlation string) bool {
		if c.Query("error") != "" {
			return false
		}
		path, err := clerk.Complete(c.Request.Context(), registrations, id, correlation, c.Query("state"), c.Query("code"))
		if err != nil || !clerkReturnAllowed(path) {
			return false
		}
		c.Redirect(http.StatusSeeOther, website+path+"?attempt="+url.QueryEscape(id))
		return true
	}))
	requireWebsiteSession := func(c *gin.Context) {
		subject := websiteSubject(c.GetHeader("Authorization"), website)
		if subject == "" {
			registrationReturnHeaders(c)
			registrationFailure(c, http.StatusUnauthorized, "registration_session_required", "Sign in to continue registration.")
			c.Abort()
			return
		}
		c.Set("auth_subject", subject)
	}
	router.GET("/clerk/completion", requireWebsiteSession, registrationBrowser(website, "attempt", func(c *gin.Context, id, correlation string) bool {
		attempt, err := clerk.Return(c.Request.Context(), registrations, id, correlation)
		if err != nil || attempt.Identity.Subject != c.GetString("auth_subject") || attempt.Confirmation == "" {
			return false
		}
		c.JSON(http.StatusOK, gin.H{"attempt": id, "confirmation": attempt.Confirmation, "expires_at": attempt.ExpiresAt})
		return true
	}))
}
