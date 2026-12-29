package httpapi

import (
	"errors"
	"net/http"

	"enx-api/middleware"
	"enx-api/pinnedsentence"

	"github.com/gin-gonic/gin"
)

func Register(r gin.IRouter, enabled bool, store pinnedsentence.Store) {
	pins := r.Group("/pinned-sentences", func(c *gin.Context) {
		if !enabled {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": "disabled"})
		}
	})
	pins.GET("", func(c *gin.Context) {
		result, err := store.List(c.Request.Context(), middleware.GetUserIDFromContext(c))
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"code": "internal-error"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"pins": result})
	})
	pins.POST("", func(c *gin.Context) {
		var input pinnedsentence.Create
		if err := c.ShouldBindJSON(&input); err != nil || !input.Valid() {
			c.JSON(http.StatusBadRequest, gin.H{"code": "invalid-input"})
			return
		}
		pin, err := store.Create(c.Request.Context(), middleware.GetUserIDFromContext(c), input)
		switch {
		case errors.Is(err, pinnedsentence.ErrRequestConflict):
			c.JSON(http.StatusConflict, gin.H{"code": "request-conflict"})
		case errors.Is(err, pinnedsentence.ErrAccountUnavailable):
			c.JSON(http.StatusForbidden, gin.H{"code": "account-unavailable"})
		case errors.Is(err, pinnedsentence.ErrPinLimit):
			c.JSON(http.StatusConflict, gin.H{"code": "pin-limit"})
		case err != nil:
			c.JSON(http.StatusInternalServerError, gin.H{"code": "internal-error"})
		default:
			c.JSON(http.StatusOK, pin)
		}
	})
	pins.DELETE("/:id", func(c *gin.Context) {
		if err := store.Delete(c.Request.Context(), middleware.GetUserIDFromContext(c), c.Param("id")); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"code": "internal-error"})
			return
		}
		c.Status(http.StatusNoContent)
	})
}
