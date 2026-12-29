package readingposition

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"

	"enx-api/middleware"
	"enx-api/readinganchor"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func RequireEnabled(enabled bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !enabled {
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"code": "feature_disabled"})
		}
	}
}

func Register(routes gin.IRoutes, db *gorm.DB) {
	s := store{db: db}
	routes.GET("", func(c *gin.Context) {
		query, err := url.ParseQuery(c.Request.URL.RawQuery)
		if err != nil {
			invalid(c)
			return
		}
		if keys, ok := query["bookKey"]; ok {
			if len(keys) != 1 || !validPageKey(keys[0]) {
				invalid(c)
				return
			}
			position, err := s.resume(c.Request.Context(), middleware.GetUserIDFromContext(c), keys[0])
			respond(c, "position", position, err)
			return
		}
		positions, err := s.list(c.Request.Context(), middleware.GetUserIDFromContext(c))
		respond(c, "positions", positions, err)
	})
	routes.PUT("", func(c *gin.Context) {
		var input struct {
			BookKey string               `json:"bookKey"`
			Anchor  readinganchor.Anchor `json:"anchor"`
		}
		decoder := json.NewDecoder(c.Request.Body)
		if decoder.Decode(&input) != nil || decoder.Decode(new(json.RawMessage)) != io.EOF ||
			!validPageKey(input.BookKey) || !validPageKey(input.Anchor.SourceURL) || !input.Anchor.Valid() {
			invalid(c)
			return
		}
		position, err := s.save(c.Request.Context(), middleware.GetUserIDFromContext(c), input.BookKey, input.Anchor)
		respond(c, "position", position, err)
	})
}

func invalid(c *gin.Context) {
	c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_position"})
}

func respond(c *gin.Context, key string, value any, err error) {
	if errors.Is(err, errAccountUnavailable) {
		c.JSON(http.StatusForbidden, gin.H{"code": "account_unavailable"})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "reading_positions_unavailable"})
		return
	}
	c.JSON(http.StatusOK, gin.H{key: value})
}
