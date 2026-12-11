package middleware

import (
	"enx-api/preferences"

	"github.com/gin-gonic/gin"
)

// AcceptLanguage puts the request's raw Accept-Language header into the
// request context, where the preference read infers a first-time user's
// explanation language from it (ADR-129 Decision 2).
func AcceptLanguage() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Request = c.Request.WithContext(preferences.WithAcceptLanguage(c.Request.Context(), c.GetHeader("Accept-Language")))
		c.Next()
	}
}
