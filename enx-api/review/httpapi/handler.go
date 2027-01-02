// Package httpapi serves the review session and answers (ADR-097).
package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"enx-api/dictionary"
	dictionaryhttp "enx-api/dictionary/httpapi"
	"enx-api/middleware"
	"enx-api/platform/logger"
	"enx-api/review"

	"github.com/gin-gonic/gin"
)

// Service is the slice of review.Service the handler uses.
type Service interface {
	Candidates(ctx context.Context, userID string, dailyLimit int) ([]review.Candidate, *review.Allowance, error)
	Answer(ctx context.Context, userID, wordID string, rating review.Rating, dailyLimit int) (review.AnswerResult, error)
}

// Resolver turns a candidate into a definition without metering.
type Resolver interface {
	Resolve(ctx context.Context, english, userID string, lang dictionary.Language) (dictionary.Result, error)
	StoredEnglishFor(userID string) *dictionary.StoredEnglish
}

// Handler serves GET /api/me/review/session and POST /api/me/review/answers.
type Handler struct {
	svc            Service
	resolve        Resolver
	languages      dictionary.ExplanationLanguages
	tiers          dictionary.QuotaTierSource
	freeDailyLimit int
}

// NewHandler wires the review HTTP API. languages and tiers may be nil only
// in tests that replace them before serving.
func NewHandler(svc Service, resolve Resolver, languages dictionary.ExplanationLanguages, tiers dictionary.QuotaTierSource, freeDailyLimit int) *Handler {
	return &Handler{svc: svc, resolve: resolve, languages: languages, tiers: tiers, freeDailyLimit: freeDailyLimit}
}

type cardJSON struct {
	WordID          string                     `json:"wordId"`
	English         string                     `json:"english"`
	Chinese         string                     `json:"chinese"`
	Pronunciation   string                     `json:"pronunciation"`
	Senses          []dictionaryhttp.SenseJSON `json:"senses,omitempty"`
	LemmaNote       string                     `json:"lemmaNote,omitempty"`
	PronunciationUS string                     `json:"pronunciationUS,omitempty"`
	PronunciationUK string                     `json:"pronunciationUK,omitempty"`
}

// Session returns up to 20 due-or-new cards with definitions in the user's
// explanation language, capped by the remaining daily allowance (ADR-177).
func (h *Handler) Session(c *gin.Context) {
	userID, ok := middleware.RequireUserID(c, "Unauthorized")
	if !ok {
		return
	}
	lang, ok := h.explanationLanguage(c, userID)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	candidates, allowance, err := h.svc.Candidates(ctx, userID, h.dailyLimit(ctx, userID))
	if err != nil {
		logger.Errorf("review session: list candidates for %s: %v", userID, err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Review is temporarily unavailable."})
		return
	}
	var english *dictionary.StoredEnglish
	if lang == dictionary.LanguageEnglish {
		english = h.resolve.StoredEnglishFor(userID)
	}
	limit := review.SessionLimit
	if allowance != nil {
		limit = min(limit, allowance.Remaining)
	}
	cards := make([]cardJSON, 0, min(len(candidates), limit))
	ready := 0
	for _, cand := range candidates {
		card, ok := h.sessionCard(ctx, cand, userID, lang, english)
		if ok {
			ready++
			if len(cards) < limit {
				cards = append(cards, card)
			}
		}
	}
	body := gin.H{"cards": cards, "ready": ready}
	addAllowance(body, allowance)
	c.JSON(http.StatusOK, body)
}

func (h *Handler) sessionCard(ctx context.Context, cand review.Candidate, userID string, lang dictionary.Language, english *dictionary.StoredEnglish) (cardJSON, bool) {
	card := cardJSON{WordID: cand.WordID, English: cand.English}
	if lang == dictionary.LanguageEnglish {
		definition, err := english.ReadForWord(ctx, cand.English, cand.WordID)
		if err != nil || definition == nil || len(definition.Senses) == 0 {
			return cardJSON{}, false
		}
		card.Senses = dictionaryhttp.ToSensesJSON(definition.Senses)
		card.LemmaNote = definition.LemmaNote
		card.PronunciationUS = definition.PronunciationUS
		card.PronunciationUK = definition.PronunciationUK
		return card, true
	}

	res, err := h.resolve.Resolve(ctx, cand.English, userID, lang)
	if err != nil || !hasChineseDefinition(res) {
		return cardJSON{}, false
	}
	card.Chinese = res.Chinese
	card.Pronunciation = res.Pronunciation
	return card, true
}

type answerBody struct {
	WordID string `json:"wordId"`
	Rating string `json:"rating"`
}

// Answer records one FSRS rating for a session candidate.
func (h *Handler) Answer(c *gin.Context) {
	userID, ok := middleware.RequireUserID(c, "Unauthorized")
	if !ok {
		return
	}
	var body answerBody
	if err := c.ShouldBindJSON(&body); err != nil || body.WordID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "code": "invalid_body", "message": "Send wordId and rating."})
		return
	}
	rating, ok := review.ParseRating(body.Rating)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "code": "invalid_rating", "message": "Rating must be again, hard, good or easy."})
		return
	}
	ctx := c.Request.Context()
	result, err := h.svc.Answer(ctx, userID, body.WordID, rating, h.dailyLimit(ctx, userID))
	switch {
	case err == nil:
		response := gin.H{"wordId": body.WordID, "due": result.Due.UTC().Format(time.RFC3339)}
		addAllowance(response, result.Allowance)
		c.JSON(http.StatusOK, response)
	case errors.Is(err, review.ErrDailyLimitReached):
		c.JSON(http.StatusTooManyRequests, gin.H{"success": false, "code": "review_daily_limit_reached", "message": "You've reached today's review limit."})
	case errors.Is(err, review.ErrWordGone):
		c.JSON(http.StatusNotFound, gin.H{"success": false, "code": "not_found", "message": "That word was not found."})
	case errors.Is(err, review.ErrNotDue):
		c.JSON(http.StatusConflict, gin.H{"success": false, "code": "not_due", "message": "That word is not due for review."})
	default:
		logger.Errorf("review answer: %s for %s: %v", body.WordID, userID, err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Review is temporarily unavailable."})
	}
}

func (h *Handler) dailyLimit(ctx context.Context, userID string) int {
	tier, _ := dictionary.QuotaTierOf(ctx, h.tiers, userID)
	if tier == dictionary.TierFree {
		return h.freeDailyLimit
	}
	return 0
}

func addAllowance(body gin.H, allowance *review.Allowance) {
	if allowance != nil {
		body["dailyLimit"] = allowance.DailyLimit
		body["remaining"] = allowance.Remaining
	}
}

func (h *Handler) explanationLanguage(c *gin.Context, userID string) (dictionary.Language, bool) {
	lang, err := h.languages.ExplanationLanguage(c.Request.Context(), userID)
	if err != nil {
		logger.Errorf("review session: explanation language for %s: %v", userID, err)
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"success": false,
			"message": "Review is temporarily unavailable.",
		})
		return "", false
	}
	return lang, true
}

func hasChineseDefinition(res dictionary.Result) bool {
	switch res.Source {
	case dictionary.SourceMiss, dictionary.SourceTimeout, dictionary.SourceError, "":
		return false
	}
	return res.Chinese != ""
}
