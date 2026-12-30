// Package httpapi serves the signed-in invite endpoints of the beta domain
// (ADR-102 Decision 5).
package httpapi

import (
	"context"
	"errors"
	"net/http"

	"enx-api/beta"
	"enx-api/billing/credit"
	"enx-api/middleware"
	"enx-api/platform/httpjson"
	"enx-api/platform/logger"

	"github.com/gin-gonic/gin"
)

// Service is the slice of beta.Service the handlers use.
type Service interface {
	Preview(ctx context.Context, token, userID string) (beta.Preview, error)
	Claim(ctx context.Context, token, userID string) (beta.ClaimResult, error)
	PreviewLink(ctx context.Context, token string) (beta.Preview, error)
}

// Handler serves GET /api/beta/invites/:token and
// POST /api/beta/invites/:token/claim; both sit behind clerkAuth.
type Handler struct{ svc Service }

func NewHandler(svc Service) *Handler { return &Handler{svc: svc} }

// Register mounts the invite endpoints on the authenticated /api group.
func (h *Handler) Register(api gin.IRoutes) {
	api.GET("/beta/invites/:token", h.Status)
	api.POST("/beta/invites/:token/claim", h.Claim)
}

// RegisterPublic mounts the sign-in-free invite preview (ADR-115 Decision 2)
// on a router with no auth middleware.
func (h *Handler) RegisterPublic(r gin.IRoutes) {
	r.GET("/api/beta/invite-previews/:token", h.LinkStatus)
}

// refusals maps every state but claimable to its POST status and message.
var refusals = map[beta.State]struct {
	status  int
	message string
}{
	beta.StateNotFound:       {http.StatusNotFound, "This invite link was not found."},
	beta.StateProgramEnded:   {http.StatusConflict, "This beta has ended."},
	beta.StateUnavailable:    {http.StatusServiceUnavailable, "Beta sign-up is not available right now."},
	beta.StateAlreadyMember:  {http.StatusConflict, "You're already in this beta"},
	beta.StateAlreadyClaimed: {http.StatusConflict, "You have already joined this beta."},
	beta.StateRevoked:        {http.StatusConflict, "This invite link has been revoked."},
	beta.StateExpired:        {http.StatusConflict, "This invite link has expired."},
	beta.StateWrongEmail:     {http.StatusConflict, "This invite is for a different email address."},
	beta.StateFull:           {http.StatusConflict, "This invite link has no places left."},
}

// Status handles the read-only GET: always 200 for a decided state.
func (h *Handler) Status(c *gin.Context) {
	p, err := h.svc.Preview(c.Request.Context(), c.Param("token"), middleware.GetUserIDFromContext(c))
	if h.failed(c, "status", err) {
		return
	}
	body := previewBody(p)
	body["success"] = true
	addRemovedMembership(body, p.State, p.EndReason)
	c.JSON(http.StatusOK, body)
}

// LinkStatus handles the public GET: the link-level state for any visitor. It
// ignores who asks and is never cached, since a link's state changes.
func (h *Handler) LinkStatus(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	p, err := h.svc.PreviewLink(c.Request.Context(), c.Param("token"))
	if h.failed(c, "link status", err) {
		return
	}
	c.JSON(http.StatusOK, previewBody(p))
}

// addRemovedMembership names a removed membership on the signed-in
// already_claimed refusal. Every other state omits the key, including an
// ended program and a claim record with no membership row, so those bodies
// stay as deployed clients see them. The public preview does not call this:
// previewBody stays free of account fields.
func addRemovedMembership(body gin.H, state beta.State, reason string) {
	if state == beta.StateAlreadyClaimed && reason == beta.EndReasonRemoved {
		body["membershipEndReason"] = beta.EndReasonRemoved
	}
}

func previewBody(p beta.Preview) gin.H {
	body := gin.H{"state": p.State}
	if p.ProgramName != "" {
		body["programName"] = p.ProgramName
		body["credits"] = p.Credits
		body["joinCreditsExpiry"] = expiryJSON(p.JoinExpiry)
	}
	return body
}

// Claim handles the POST: 200 with the membership, or the refusal's status,
// state as `code` and an English `message`.
func (h *Handler) Claim(c *gin.Context) {
	res, err := h.svc.Claim(c.Request.Context(), c.Param("token"), middleware.GetUserIDFromContext(c))
	if h.failed(c, "claim", err) {
		return
	}
	if res.State != beta.StateClaimable {
		r, ok := refusals[res.State]
		if !ok {
			logger.Errorf("beta: claim: unexpected state %q", res.State)
			httpjson.Fail(c, http.StatusInternalServerError, "failed to join the beta")
			return
		}
		body := gin.H{"success": false, "code": res.State, "message": r.message}
		addRemovedMembership(body, res.State, res.EndReason)
		c.JSON(r.status, body)
		return
	}
	m := res.Membership
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"membership": gin.H{
			"id": m.ID, "programName": m.ProgramName, "creditsGranted": m.CreditsGranted, "startedAt": m.StartedAt.UnixMilli(),
		},
		"creditsGranted":  m.CreditsGranted,
		"creditsExpireAt": res.CreditsExpireAt,
	})
}

// failed writes the error response for err and reports whether there was one.
func (h *Handler) failed(c *gin.Context, op string, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, credit.ErrDeletionInProgress):
		c.Header("Retry-After", "60")
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "code": "deletion_in_progress", "message": "Account deletion is in progress. Try again later."})
	case errors.Is(err, credit.ErrNoUser):
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "code": "user_not_found", "message": "User not found"})
	default:
		logger.Errorf("beta: %s: %v", op, err)
		httpjson.Fail(c, http.StatusInternalServerError, "failed to load the invite")
	}
	return true
}
