package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"enx-api/beta"
	"enx-api/middleware"
	"enx-api/platform/httpjson"
	"enx-api/platform/logger"

	"github.com/gin-gonic/gin"
)

// AdminService is the slice of beta.Admin the admin handlers use.
type AdminService interface {
	ListPrograms(ctx context.Context) ([]beta.Program, error)
	CreateProgram(ctx context.Context, name string, joinCredits int64, expiry beta.JoinExpiry, endsAt time.Time) (beta.Program, error)
	EndProgram(ctx context.Context, id int64) (beta.Program, error)
	SetProgramArchived(ctx context.Context, id int64, archived bool) (beta.Program, error)
	ExtendProgram(ctx context.Context, id int64, endsAt time.Time) (beta.Program, error)
	CreateLink(ctx context.Context, programID, maxClaims int64, allowedEmail string, expiresAt *time.Time) (beta.Link, error)
	ListLinks(ctx context.Context, programID int64) ([]beta.Link, error)
	RevokeLink(ctx context.Context, id int64) (beta.Link, error)
	ListMembers(ctx context.Context, programID int64) ([]beta.Member, error)
	RemoveMember(ctx context.Context, id int64) (beta.Member, error)
}

// AdminHandler serves the admin's beta operations (ADR-102 Decision 7). Mount
// it on the group behind RequireAdmin.
type AdminHandler struct {
	svc AdminService
	// defaultJoinCredits is the amount the create form prefills; nil when
	// there is none.
	defaultJoinCredits *int64
}

// NewAdminHandler returns the handler. proCredits is the Pro monthly credits,
// offered as the form's default join credits when it is a valid amount.
func NewAdminHandler(svc AdminService, proCredits int64) *AdminHandler {
	return &AdminHandler{svc: svc, defaultJoinCredits: beta.DefaultJoinCredits(proCredits)}
}

func (h *AdminHandler) Register(admin gin.IRoutes) {
	admin.GET("/beta/programs", h.ListPrograms)
	admin.POST("/beta/programs", h.CreateProgram)
	admin.PATCH("/beta/programs/:id", h.ExtendProgram)
	admin.POST("/beta/programs/:id/end", h.EndProgram)
	admin.POST("/beta/programs/:id/archive", h.ArchiveProgram)
	admin.POST("/beta/programs/:id/restore", h.RestoreProgram)
	admin.GET("/beta/programs/:id/links", h.ListLinks)
	admin.POST("/beta/programs/:id/links", h.CreateLink)
	admin.POST("/beta/links/:id/revoke", h.RevokeLink)
	admin.GET("/beta/programs/:id/members", h.ListMembers)
	admin.POST("/beta/members/:id/remove", h.RemoveMember)
}

func ms(t *time.Time) *int64 {
	if t == nil {
		return nil
	}
	v := t.UnixMilli()
	return &v
}

func programJSON(p beta.Program) gin.H {
	return gin.H{"id": p.ID, "name": p.Name, "join_credits": p.JoinCredits, "join_credits_expiry": expiryJSON(p.JoinExpiry), "created_at": p.CreatedAt.UnixMilli(), "ended_at": ms(p.EndedAt), "ends_at": ms(p.EndsAt), "archived_at": ms(p.ArchivedAt)}
}

func linkJSON(l beta.Link) gin.H {
	return gin.H{
		"id": l.ID, "program_id": l.ProgramID, "token": l.Token, "state": l.State,
		"max_claims": l.MaxClaims, "claim_count": l.ClaimCount, "allowed_email": l.AllowedEmail,
		"expires_at": ms(l.ExpiresAt), "revoked_at": ms(l.RevokedAt), "created_at": l.CreatedAt.UnixMilli(),
	}
}

func memberJSON(m beta.Member) gin.H {
	return gin.H{
		"id": m.ID, "program_id": m.ProgramID, "user_id": m.UserID, "email": m.Email,
		"credits_granted": m.CreditsGranted, "started_at": m.StartedAt.UnixMilli(),
		"ended_at": ms(m.EndedAt), "end_reason": m.EndReason,
	}
}

func (h *AdminHandler) ListPrograms(c *gin.Context) {
	ps, err := h.svc.ListPrograms(c.Request.Context())
	if h.failed(c, "list programs", err) {
		return
	}
	out := make([]gin.H, len(ps))
	for i, p := range ps {
		out[i] = programJSON(p)
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "programs": out, "default_join_credits": h.defaultJoinCredits})
}

func (h *AdminHandler) CreateProgram(c *gin.Context) {
	var req struct {
		Name string `json:"name"`
		// Kept as the request's own text so no float rounds it into range.
		JoinCredits json.RawMessage `json:"join_credits"`
		// JoinCreditsExpiry is parsed by joinExpiryOf, which keeps days as text too.
		JoinCreditsExpiry json.RawMessage `json:"join_credits_expiry"`
		// EndsAt is the end instant in Unix ms, kept as text for the same reason.
		EndsAt json.RawMessage `json:"ends_at"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		httpjson.Fail(c, http.StatusBadRequest, "Invalid request body.")
		return
	}
	// Only a plain integer literal is a whole number of credits; the service
	// rejects the out-of-range ones.
	joinCredits, err := strconv.ParseInt(string(req.JoinCredits), 10, 64)
	if err != nil {
		httpjson.Fail(c, http.StatusBadRequest, "join_credits must be a whole number between 1 and 5000.")
		return
	}
	expiry, err := joinExpiryOf(req.JoinCreditsExpiry)
	if h.failed(c, "create program", err) {
		return
	}
	endsAt, ok := endsAtOf(c, req.EndsAt)
	if !ok {
		return
	}
	p, err := h.svc.CreateProgram(c.Request.Context(), req.Name, joinCredits, expiry, endsAt)
	if h.failed(c, "create program", err) {
		return
	}
	audit(c, "create_program", "program", p.ID)
	c.JSON(http.StatusOK, gin.H{"success": true, "program": programJSON(p)})
}

// joinExpiryOf parses a request's join_credits_expiry. Only a plain integer
// literal is a whole number of days, so days stays the request's own text.
func joinExpiryOf(raw json.RawMessage) (beta.JoinExpiry, error) {
	// A map keeps key matching exact (a struct would accept "Kind") and shows
	// any field beyond kind and days.
	fields, err := uniqueFields(raw)
	if err != nil {
		return beta.NewJoinExpiry("", 0, false)
	}
	var kind string
	if err := json.Unmarshal(fields["kind"], &kind); err != nil {
		return beta.NewJoinExpiry("", 0, false)
	}
	rawDays, hasDays := fields["days"]
	if want := map[bool]int{false: 1, true: 2}[hasDays]; len(fields) != want {
		return beta.NewJoinExpiry("", 0, false)
	}
	if !hasDays {
		return beta.NewJoinExpiry(kind, 0, false)
	}
	days, err := strconv.ParseInt(string(rawDays), 10, 64)
	if err != nil {
		return beta.NewJoinExpiry("", 0, false)
	}
	return beta.NewJoinExpiry(kind, days, true)
}

// uniqueFields decodes a JSON object into its raw fields and rejects a repeated
// key, which a plain map decode would resolve silently to the last value.
func uniqueFields(raw json.RawMessage) (map[string]json.RawMessage, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return nil, errors.New("not an object")
	}
	fields := map[string]json.RawMessage{}
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return nil, err
		}
		key := tok.(string)
		if _, dup := fields[key]; dup {
			return nil, errors.New("duplicate key " + key)
		}
		var v json.RawMessage
		if err := dec.Decode(&v); err != nil {
			return nil, err
		}
		fields[key] = v
	}
	if _, err := dec.Token(); err != nil {
		return nil, err
	}
	return fields, nil
}

// expiryJSON is the wire form of a join credit expiry, shared by the admin
// program object and the invite preview.
func expiryJSON(e beta.JoinExpiry) gin.H {
	if e.Never() {
		return gin.H{"kind": "never"}
	}
	return gin.H{"kind": "days", "days": e.Days}
}

// endsAtOf parses a request's ends_at, kept as the request's own text so no
// float rounds it, and answers 400 itself when it is not a plain integer.
func endsAtOf(c *gin.Context, raw json.RawMessage) (time.Time, bool) {
	endsAtMs, err := strconv.ParseInt(string(raw), 10, 64)
	if err != nil {
		httpjson.Fail(c, http.StatusBadRequest, "ends_at must be an integer instant in Unix milliseconds.")
		return time.Time{}, false
	}
	return time.UnixMilli(endsAtMs), true
}

// ExtendProgram moves a running program's scheduled end later (ADR-123
// Decision 6).
func (h *AdminHandler) ExtendProgram(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	var req struct {
		EndsAt json.RawMessage `json:"ends_at"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		httpjson.Fail(c, http.StatusBadRequest, "Invalid request body.")
		return
	}
	endsAt, ok := endsAtOf(c, req.EndsAt)
	if !ok {
		return
	}
	p, err := h.svc.ExtendProgram(c.Request.Context(), id, endsAt)
	if h.failed(c, "extend program", err) {
		return
	}
	audit(c, "extend_program", "program", p.ID)
	c.JSON(http.StatusOK, gin.H{"success": true, "program": programJSON(p)})
}

func (h *AdminHandler) EndProgram(c *gin.Context) {
	h.programAction(c, "end_program", h.svc.EndProgram)
}

func (h *AdminHandler) ArchiveProgram(c *gin.Context) {
	h.programAction(c, "archive_program", func(ctx context.Context, id int64) (beta.Program, error) {
		return h.svc.SetProgramArchived(ctx, id, true)
	})
}

func (h *AdminHandler) RestoreProgram(c *gin.Context) {
	h.programAction(c, "restore_program", func(ctx context.Context, id int64) (beta.Program, error) {
		return h.svc.SetProgramArchived(ctx, id, false)
	})
}

func (h *AdminHandler) programAction(c *gin.Context, action string, run func(context.Context, int64) (beta.Program, error)) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	p, err := run(c.Request.Context(), id)
	if h.failed(c, action, err) {
		return
	}
	audit(c, action, "program", p.ID)
	c.JSON(http.StatusOK, gin.H{"success": true, "program": programJSON(p)})
}

func (h *AdminHandler) ListLinks(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	ls, err := h.svc.ListLinks(c.Request.Context(), id)
	if h.failed(c, "list links", err) {
		return
	}
	out := make([]gin.H, len(ls))
	for i, l := range ls {
		out[i] = linkJSON(l)
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "links": out})
}

func (h *AdminHandler) CreateLink(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	var req struct {
		MaxClaims    int64  `json:"max_claims"`
		AllowedEmail string `json:"allowed_email"`
		ExpiresAt    *int64 `json:"expires_at"` // Unix milliseconds
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		httpjson.Fail(c, http.StatusBadRequest, "Invalid request body.")
		return
	}
	var expires *time.Time
	if req.ExpiresAt != nil {
		t := time.UnixMilli(*req.ExpiresAt)
		expires = &t
	}
	l, err := h.svc.CreateLink(c.Request.Context(), id, req.MaxClaims, req.AllowedEmail, expires)
	if h.failed(c, "create link", err) {
		return
	}
	audit(c, "create_link", "link", l.ID)
	c.JSON(http.StatusOK, gin.H{"success": true, "link": linkJSON(l)})
}

func (h *AdminHandler) RevokeLink(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	l, err := h.svc.RevokeLink(c.Request.Context(), id)
	if h.failed(c, "revoke link", err) {
		return
	}
	audit(c, "revoke_link", "link", l.ID)
	c.JSON(http.StatusOK, gin.H{"success": true, "link": linkJSON(l)})
}

func (h *AdminHandler) ListMembers(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	ms, err := h.svc.ListMembers(c.Request.Context(), id)
	if h.failed(c, "list members", err) {
		return
	}
	out := make([]gin.H, len(ms))
	for i, m := range ms {
		out[i] = memberJSON(m)
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "members": out})
}

func (h *AdminHandler) RemoveMember(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	m, err := h.svc.RemoveMember(c.Request.Context(), id)
	if h.failed(c, "remove member", err) {
		return
	}
	audit(c, "remove_member", "membership", m.ID)
	c.JSON(http.StatusOK, gin.H{"success": true, "member": gin.H{
		"id": m.ID, "program_id": m.ProgramID, "ended_at": ms(m.EndedAt), "end_reason": m.EndReason,
	}})
}

func idParam(c *gin.Context) (int64, bool) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id < 1 {
		httpjson.Fail(c, http.StatusBadRequest, "Invalid id.")
		return 0, false
	}
	return id, true
}

// audit logs an admin action by identifiers only: never a full invite token
// or a restricted email (ADR-049).
func audit(c *gin.Context, action, kind string, id int64) {
	logger.Infof("beta admin: action=%s admin=%s %s=%d", action, middleware.GetUserIDFromContext(c), kind, id)
}

func (h *AdminHandler) failed(c *gin.Context, op string, err error) bool {
	var invalid *beta.InvalidError
	switch {
	case err == nil:
		return false
	case errors.As(err, &invalid):
		httpjson.Fail(c, http.StatusBadRequest, invalid.Message)
	case errors.Is(err, beta.ErrProgramEnded):
		httpjson.Fail(c, http.StatusBadRequest, "This beta program has ended.")
	case errors.Is(err, beta.ErrNotFound):
		httpjson.Fail(c, http.StatusNotFound, "Not found.")
	default:
		logger.Errorf("beta admin: %s: %v", op, err)
		httpjson.Fail(c, http.StatusInternalServerError, "Beta admin request failed.")
	}
	return true
}
