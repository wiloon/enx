package billing

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"strconv"
	"strings"
	"time"

	"enx-api/account"
	"enx-api/billing/credit"
	"enx-api/platform/httpjson"
	"enx-api/platform/logger"

	"github.com/gin-gonic/gin"
)

// GrantCredits handles POST /api/admin/credits/grant: an admin adds top-up
// credits to any user, named by enx id or email, recorded as GRANT_ADMIN with the reason
// (ADR-049 Decision 2) -- for testing on homelab and for support comps in
// production. Mount behind clerkAuth + RequireAdmin.
// One grant is capped at credit.MaxAdminGrantAmount (#1098).
func (h *Handler) GrantCredits(c *gin.Context) {
	h.adjustCredits(c, "GrantCredits", "granted", credit.MaxAdminGrantAmount, h.ledger.GrantAdmin)
}

// DeductCredits handles POST /api/admin/credits/deduct: an admin takes
// top-up credits from any user, named by enx id or email, recorded as DEDUCT_ADMIN with the
// reason; the balance may go negative (ADR-049 Decision 3). Mount behind
// clerkAuth + RequireAdmin.
func (h *Handler) DeductCredits(c *gin.Context) {
	h.adjustCredits(c, "DeductCredits", "deducted", noAmountLimit, h.ledger.DeductAdmin)
}

// noAmountLimit: the change takes any positive amount.
const noAmountLimit int64 = 0

// adjustCredits is the shared body of GrantCredits and DeductCredits: resolve
// the user by enx id or by email, apply the ledger change, answer with the
// new balance. A maxAmount above zero refuses a larger amount with 400
// before the user lookup, so bad input never answers 404 or 409.
func (h *Handler) adjustCredits(c *gin.Context, name, verb string, maxAmount int64, apply func(ctx context.Context, userID string, amount int64, note string) error) {
	var req adjustCreditsRequest
	err := c.ShouldBindJSON(&req)
	req.UserID = strings.TrimSpace(req.UserID)
	req.Email = strings.TrimSpace(req.Email)
	req.Reason = strings.TrimSpace(req.Reason)
	if err != nil || req.Reason == "" || (req.UserID == "") == (req.Email == "") ||
		(req.Email != "" && !validEmail(req.Email)) {
		httpjson.Fail(c, http.StatusBadRequest, "exactly one of userId or a valid email, a positive amount and a reason are required")
		return
	}
	if maxAmount > 0 && req.Amount > maxAmount {
		httpjson.Fail(c, http.StatusBadRequest, grantLimitMessage())
		return
	}

	user, ok := h.adjustTarget(c, req)
	if !ok {
		return
	}

	ctx := c.Request.Context()
	if err := apply(ctx, user.ID, req.Amount, req.Reason); err != nil {
		if errors.Is(err, credit.ErrAdminGrantExceedsLimit) {
			httpjson.Fail(c, http.StatusBadRequest, grantLimitMessage())
			return
		}
		if errors.Is(err, credit.ErrDeletionInProgress) {
			c.Header("Retry-After", "60")
			c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "code": "deletion_in_progress", "message": "Account deletion is in progress. Try again later."})
			return
		}
		if errors.Is(err, credit.ErrNoUser) {
			httpjson.Fail(c, http.StatusNotFound, "no user with that id")
			return
		}
		logger.Errorf("admin %s(user=%s amount=%d) failed: %v", name, user.ID, req.Amount, err)
		httpjson.Fail(c, http.StatusInternalServerError, "failed to update credits")
		return
	}

	balance, err := h.ledger.Balance(ctx, user.ID)
	if err != nil {
		logger.Errorf("admin %s: Balance(user=%s) failed: %v", name, user.ID, err)
		httpjson.Fail(c, http.StatusInternalServerError, "credits updated, but failed to read new balance")
		return
	}

	logger.Infof("admin %s: %s %s %d credits for user=%s (email=%s reason=%q), new balance=%d",
		name, c.GetString("auth_subject"), verb, req.Amount, user.ID, user.Email, req.Reason, balance)

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"userId":  user.ID,
		"email":   user.Email,
		verb:      req.Amount,
		"balance": balance,
		"reason":  req.Reason,
	})
}

// adjustTarget finds the one user the request names, or answers the request
// itself: 404 for nobody, 409 with the candidates for an email several users
// share (users.email is not unique, ADR-015 2026-10-20 note §4). userId is
// the enx id; it never falls back to email or the Clerk id.
func (h *Handler) adjustTarget(c *gin.Context, req adjustCreditsRequest) (*account.User, bool) {
	ctx := c.Request.Context()
	if req.UserID != "" {
		user, ok, err := h.users.Get(ctx, req.UserID)
		if err != nil {
			logger.Errorf("admin credits: look up user %s: %v", req.UserID, err)
		}
		if err != nil || !ok {
			httpjson.Fail(c, http.StatusNotFound, "no user with that id")
			return nil, false
		}
		return &user, true
	}

	users, err := h.users.GetByEmail(ctx, req.Email)
	if err != nil {
		logger.Errorf("admin credits: look up users by email: %v", err)
		httpjson.Fail(c, http.StatusInternalServerError, "failed to look up the user")
		return nil, false
	}
	switch len(users) {
	case 0:
		httpjson.Fail(c, http.StatusNotFound, "no user with that email (they must sign in at least once first)")
		return nil, false
	case 1:
		return &users[0], true
	}
	candidates := make([]gin.H, len(users))
	for i, u := range users {
		var lastLoginAt any
		if !u.LastLoginTime.IsZero() {
			lastLoginAt = u.LastLoginTime.UTC().Format(time.RFC3339)
		}
		candidates[i] = gin.H{"userId": u.ID, "status": u.Status, "lastLoginAt": lastLoginAt}
	}
	c.JSON(http.StatusConflict, gin.H{
		"success":    false,
		"code":       "ambiguous_email",
		"message":    "More than one user has that email. Choose one by user ID.",
		"candidates": candidates,
	})
	return nil, false
}

// grantLimitMessage names credit.MaxAdminGrantAmount, e.g. "A single grant
// may be at most 10,000 credits."
func grantLimitMessage() string {
	digits := strconv.FormatInt(credit.MaxAdminGrantAmount, 10)
	var b strings.Builder
	for i, d := range digits {
		if i > 0 && (len(digits)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(d)
	}
	return fmt.Sprintf("A single grant may be at most %s credits.", b.String())
}

func validEmail(s string) bool {
	addr, err := mail.ParseAddress(s)
	return err == nil && addr.Address == s
}

// adjustCreditsRequest names the user by exactly one of UserID (the enx id)
// and Email.
type adjustCreditsRequest struct {
	UserID string `json:"userId"`
	Email  string `json:"email"`
	Amount int64  `json:"amount" binding:"required,gt=0"`
	Reason string `json:"reason" binding:"required"`
}
