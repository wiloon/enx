package middleware_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"enx-api/entitlement"
	"enx-api/middleware"
	"enx-api/preferences"

	"github.com/gin-gonic/gin"
)

type languageStore map[preferences.Key]any

func (s languageStore) Load(context.Context, string) (map[preferences.Key]any, error) { return s, nil }
func (s languageStore) LoadKey(_ context.Context, _ string, key preferences.Key) (any, bool, error) {
	v, ok := s[key]
	return v, ok, nil
}
func (s languageStore) Save(_ context.Context, _ string, key preferences.Key, value any) error {
	s[key] = value
	return nil
}
func (s languageStore) SaveIfAbsent(ctx context.Context, userID string, key preferences.Key, value any) error {
	return s.Save(ctx, userID, key, value)
}
func (s languageStore) Clear(context.Context, string, preferences.Key) error { return nil }

type anyone struct{}

func (anyone) Status(context.Context, string) (entitlement.Status, error) {
	return entitlement.Status{}, nil
}

// The header reaches the preference read through the request context.
func TestAcceptLanguageReachesThePreferenceRead(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := languageStore{}
	svc := preferences.NewService(store, anyone{})
	router := gin.New()
	router.Use(middleware.AcceptLanguage())
	router.GET("/", func(c *gin.Context) {
		got, err := svc.EffectiveEnum(c.Request.Context(), "u1", preferences.ExplanationLanguage)
		if err != nil {
			t.Error(err)
		}
		c.String(http.StatusOK, got)
	})

	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Accept-Language", "zh-TW,zh;q=0.8")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Body.String() != "zh-Hans" || store[preferences.ExplanationLanguage] != "zh-Hans" {
		t.Fatalf("answered %q, stored %v; want zh-Hans stored", w.Body.String(), store[preferences.ExplanationLanguage])
	}
}
