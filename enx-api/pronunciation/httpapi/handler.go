package httpapi

import (
	"context"
	"encoding/json"
	"enx-api/platform/httpjson"
	"enx-api/pronunciation"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
)

func RequireAnonymousAccess(enabled bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !enabled {
			c.Abort()
			httpjson.Fail(c, http.StatusForbidden, "Pronunciation recordings without an account are turned off.")
		}
	}
}

type RecordingIndex interface {
	Resolve(context.Context, string) (*pronunciation.Recording, error)
}

func Recording(index RecordingIndex) gin.HandlerFunc {
	return func(c *gin.Context) {
		mediaType, _, _ := mime.ParseMediaType(c.GetHeader("Content-Type"))
		if mediaType != "application/json" {
			httpjson.Fail(c, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4<<10)
		data, err := io.ReadAll(c.Request.Body)
		var tooLarge *http.MaxBytesError
		var req struct {
			Word string `json:"word"`
		}
		switch {
		case errors.As(err, &tooLarge):
			httpjson.Fail(c, http.StatusRequestEntityTooLarge, "Request body exceeds 4 KiB.")
			return
		case err != nil || json.Unmarshal(data, &req) != nil || !validWord(req.Word):
			httpjson.Fail(c, http.StatusBadRequest, "Send a single word of up to 64 characters in \"word\".")
			return
		}
		recording, err := index.Resolve(c.Request.Context(), req.Word)
		switch {
		case err != nil:
			c.JSON(http.StatusOK, gin.H{"status": "unavailable"})
		case recording == nil:
			c.JSON(http.StatusOK, gin.H{"status": "missing"})
		default:
			c.JSON(http.StatusOK, gin.H{"status": "available", "recording": recording})
		}
	}
}

func validWord(word string) bool {
	if utf8.RuneCountInString(word) > 64 {
		return false
	}
	hasLetterOrNumber := false
	for _, r := range word {
		switch {
		case unicode.IsLetter(r) || unicode.IsNumber(r):
			hasLetterOrNumber = true
		case unicode.IsMark(r) || strings.ContainsRune("-'’", r):
		default:
			return false
		}
	}
	return hasLetterOrNumber
}
