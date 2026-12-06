package translate

import (
	"strings"

	"enx-api/dictionary"

	"github.com/gin-gonic/gin"
)

func isSentence(raw string) bool {
	return strings.Contains(raw, " ")
}

func respondSentenceUnavailable(c *gin.Context, raw string) {
	word := dictionary.Word{}
	word.English = raw
	word.Key = strings.ToLower(raw)
	word.Chinese = SentenceTranslationNotice
	c.JSON(200, word)
}
