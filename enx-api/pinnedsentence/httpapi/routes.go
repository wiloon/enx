package httpapi

import (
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
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"code": "internal-error"})
			return
		}
		c.JSON(http.StatusOK, pin)
	})
	pins.DELETE("/:id", unavailable)
}

func unavailable(c *gin.Context) {
	c.JSON(http.StatusNotImplemented, gin.H{"code": "unavailable"})
}
