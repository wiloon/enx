package wordlist

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"enx-api/dictionary"
	"enx-api/middleware"
	"enx-api/platform/httpjson"
	"enx-api/platform/httpquery"
	"enx-api/platform/logger"
)

type entryResponse struct {
	English         string `json:"english"`
	Chinese         string `json:"chinese"`
	Pronunciation   string `json:"pronunciation"`
	QueryCount      int    `json:"queryCount"`
	Known           bool   `json:"known"`
	FirstLookedUpAt string `json:"firstLookedUpAt"`
	LastLookedUpAt  string `json:"lastLookedUpAt"`
	// Sense is the first English sense; null in Chinese, or with none to show.
	Sense *Sense `json:"sense"`
}

// Handler serves the word list.
type Handler struct {
	wordList  WordList
	languages dictionary.ExplanationLanguages
	senses    EnglishSenses
}

// NewHandler returns a Handler on wordList that explains each user's words in
// their explanation language (ADR-137), reading the English senses from senses.
func NewHandler(wordList WordList, languages dictionary.ExplanationLanguages, senses EnglishSenses) *Handler {
	return &Handler{wordList: wordList, languages: languages, senses: senses}
}

// List handles GET /api/me/words?status=all|learning|known&sort=recent|lookups&q=&limit=&offset=.
//
// Not on the metered path: it reads the user's own rows and looks nothing up,
// so it sits outside ADR-018's single metering seam.
func (h *Handler) List(c *gin.Context) {
	status, err := ParseStatus(c.Query("status"))
	if err != nil {
		httpjson.Fail(c, http.StatusBadRequest, "status must be all, learning or known")
		return
	}
	sort, err := ParseSort(c.Query("sort"))
	if err != nil {
		httpjson.Fail(c, http.StatusBadRequest, "sort must be recent or lookups")
		return
	}
	// Absent means 0, which Query.normalize turns into the default.
	limit, ok := httpquery.Int(c, "limit", 0)
	if !ok {
		httpjson.Fail(c, http.StatusBadRequest, "limit must be a whole number")
		return
	}
	offset, ok := httpquery.Int(c, "offset", 0)
	if !ok {
		httpjson.Fail(c, http.StatusBadRequest, "offset must be a whole number")
		return
	}

	userID := middleware.GetUserIDFromContext(c)
	language, err := h.languages.ExplanationLanguage(c.Request.Context(), userID)
	if err != nil {
		logger.Errorf("wordlist: could not read the explanation language of user %s: %v", userID, err)
		httpjson.Fail(c, http.StatusInternalServerError, "could not load your word list")
		return
	}
	page, err := h.wordList.List(c.Request.Context(), userID, Query{
		Status: status,
		Search: c.Query("q"),
		Sort:   sort,
		Limit:  limit,
		Offset: offset,
	})
	if err != nil {
		logger.Errorf("wordlist: list failed for user %s: %v", userID, err)
		httpjson.Fail(c, http.StatusInternalServerError, "could not load your word list")
		return
	}

	if language == dictionary.LanguageEnglish {
		if err := explainInEnglish(c.Request.Context(), userID, page.Entries, h.senses); err != nil {
			logger.Warnf("wordlist: some words of user %s have no English sense: %v", userID, err)
		}
	}

	out := make([]entryResponse, len(page.Entries))
	for i, e := range page.Entries {
		out[i] = entryResponse{
			English:         e.English,
			Chinese:         e.Chinese,
			Pronunciation:   e.Pronunciation,
			QueryCount:      e.QueryCount,
			Known:           e.Known,
			FirstLookedUpAt: e.FirstLookedUpAt.Format(time.RFC3339),
			LastLookedUpAt:  e.LastLookedUpAt.Format(time.RFC3339),
			Sense:           e.Sense,
		}
	}
	c.JSON(http.StatusOK, gin.H{
		"success": true, "total": page.Total, "words": out, "explanationLanguage": language,
	})
}

// Remove handles DELETE /api/me/words/:english.
func (h *Handler) Remove(c *gin.Context) {
	userID := middleware.GetUserIDFromContext(c)
	english := c.Param("english")
	if err := h.wordList.Remove(c.Request.Context(), userID, english); err != nil {
		logger.Errorf("wordlist: remove %q failed for user %s: %v", english, userID, err)
		httpjson.Fail(c, http.StatusInternalServerError, "could not remove the word")
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}
