package server

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"enx-api/config"
	"enx-api/platform/clerktest"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"
)

// The router serves the signed-in user's own reading statistics and Word List
// from the database it was built on.
func TestE2E_SignedInStatsOverviewAndWordList(t *testing.T) {
	env := clerktest.NewEnv(t)
	cfg := config.Default()
	cfg.Clerk = env.Config()
	db := sqlitextest.Open(t)

	const sub = "user_e2estatswords"
	token := env.SignSessionToken(t, jwt.MapClaims{
		"sub": sub, "email": "stats-words@example.com", "name": "stats-words",
	})
	ts, done := e2eServer(t, db, cfg)
	defer done()

	getJSON := func(path string, body any) {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, ts.URL+path, nil)
		if err != nil {
			t.Fatalf("new request: %v", err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := ts.Client().Do(req)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		defer func() { _ = resp.Body.Close() }()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s: status = %d, want 200", path, resp.StatusCode)
		}
		if err := json.NewDecoder(resp.Body).Decode(body); err != nil {
			t.Fatalf("GET %s: decode body: %v", path, err)
		}
	}

	// The first signed-in request creates the user the rows belong to.
	var me map[string]any
	getJSON("/api/me", &me)
	var user sqlitex.User
	if err := db.Where("auth_subject = ?", sub).First(&user).Error; err != nil {
		t.Fatalf("find the signed-in user: %v", err)
	}

	today := time.Now().UTC().Format("2006-01-02")
	if err := db.Exec("INSERT INTO daily_stats (user_id, date, words_read) VALUES (?, ?, ?)",
		user.Id, today, 321).Error; err != nil {
		t.Fatalf("seed daily_stats: %v", err)
	}
	if err := db.Create(&sqlitex.Word{Id: "w-wired", English: "wired"}).Error; err != nil {
		t.Fatalf("seed word: %v", err)
	}
	if err := db.Create(&sqlitex.UserDict{UserId: user.Id, WordId: "w-wired", QueryCount: 1}).Error; err != nil {
		t.Fatalf("seed user_dicts: %v", err)
	}

	var overview struct {
		Today struct {
			WordsRead int64 `json:"wordsRead"`
		} `json:"today"`
	}
	getJSON("/api/stats/overview?date="+today, &overview)
	if overview.Today.WordsRead != 321 {
		t.Errorf("today.wordsRead = %d, want 321", overview.Today.WordsRead)
	}

	var list struct {
		Total int64 `json:"total"`
		Words []struct {
			English string `json:"english"`
		} `json:"words"`
	}
	getJSON("/api/me/words", &list)
	if list.Total != 1 || len(list.Words) != 1 || list.Words[0].English != "wired" {
		t.Errorf("word list = %+v, want only \"wired\" with total 1", list)
	}
}
