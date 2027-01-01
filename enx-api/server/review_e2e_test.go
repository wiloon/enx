package server

import (
	"net/http"
	"testing"

	"enx-api/config"
	"enx-api/platform/clerktest"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"

	"github.com/golang-jwt/jwt/v5"
)

func TestE2E_ReviewRoutesUseTheLoadedDailyLimit(t *testing.T) {
	t.Setenv("REVIEW_FREE_DAILY_LIMIT", "1")
	cfg, err := config.Load("")
	if err != nil {
		t.Fatal(err)
	}
	env := clerktest.NewEnv(t)
	cfg.Clerk, cfg.OIDC, cfg.AuthProvider = env.Config(), config.Default().OIDC, "clerk"
	cfg.Credits.Trial = noTrialConfig().Credits.Trial
	const subject = "user_review_limit"
	token := env.SignSessionToken(t, jwt.MapClaims{"sub": subject, "email": "review-limit@example.com"})
	db := sqlitextest.Open(t)
	ts, done := e2eServer(t, db, cfg)
	defer done()
	status, profile := doJSONBody(t, http.MethodGet, ts.URL+"/api/me", token, nil)
	userID, _ := profile["id"].(string)
	if status != http.StatusOK || userID == "" {
		t.Fatalf("signed-in profile: status %d body %v", status, profile)
	}

	setExplanationLanguage(t, ts.URL, token, "zh-Hans")
	definition := "释义"
	for _, id := range []string{"w1", "w2"} {
		if err := db.Create(&sqlitex.Word{Id: id, English: id, Chinese: &definition}).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&sqlitex.UserDict{UserId: userID, WordId: id, QueryCount: 1}).Error; err != nil {
			t.Fatal(err)
		}
	}

	status, session := doJSONBody(t, http.MethodGet, ts.URL+"/api/me/review/session", token, nil)
	cards, _ := session["cards"].([]any)
	if status != http.StatusOK || session["dailyLimit"] != float64(1) || session["remaining"] != float64(1) ||
		session["ready"] != float64(2) || len(cards) != 1 {
		t.Fatalf("review session: status %d body %v", status, session)
	}

	endpoint := ts.URL + "/api/me/review/answers"
	status, answer := doJSONBody(t, http.MethodPost, endpoint, token, map[string]string{"wordId": "w1", "rating": "easy"})
	if status != http.StatusOK || answer["dailyLimit"] != float64(1) || answer["remaining"] != float64(0) {
		t.Fatalf("first answer: status %d body %v", status, answer)
	}
	status, answer = doJSONBody(t, http.MethodPost, endpoint, token, map[string]string{"wordId": "w2", "rating": "easy"})
	if status != http.StatusTooManyRequests || answer["code"] != "review_daily_limit_reached" {
		t.Fatalf("second answer: status %d body %v", status, answer)
	}
}
