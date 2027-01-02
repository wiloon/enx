package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"enx-api/dictionary"
	dictadapters "enx-api/dictionary/adapters"
	"enx-api/repo"
	"enx-api/review"
	reviewadapters "enx-api/review/adapters"
	"enx-api/schema"
	"enx-api/utils/sqlitex"
	"enx-api/wordlist"

	"github.com/gin-gonic/gin"
)

func setupSessionDB(t *testing.T) {
	t.Helper()
	sqlitex.Init(filepath.Join(t.TempDir(), "review-session.db"))
	gin.SetMode(gin.TestMode)
}

func seedLiveWord(t *testing.T, id, english, chinese string) {
	t.Helper()
	ch, pr := chinese, "pron"
	if err := sqlitex.DB.Create(&schema.Word{
		Id: id, English: english, Chinese: &ch, Pronunciation: &pr, CreatedAt: 1, UpdatedAt: 1,
	}).Error; err != nil {
		t.Fatal(err)
	}
}

func fixedClock(at time.Time) func() time.Time { return func() time.Time { return at } }

func productionSessionHandler(t *testing.T, at time.Time, languages stubLanguages, tiers dictionary.QuotaTierSource, resolve Resolver) *Handler {
	t.Helper()
	svc := review.NewService(reviewadapters.NewStore(sqlitex.DB), fixedClock(at))
	return NewHandler(svc, resolve, languages, tiers, 10)
}

func TestSessionIncludesADueLapsedWordAndLeavesCountsAlone(t *testing.T) {
	setupSessionDB(t)
	at := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	seedLiveWord(t, "w-lapse", "serendipity", "意外发现")
	seedLiveWord(t, "w-fresh", "cat", "猫")
	if err := sqlitex.DB.Create(&repo.UserDict{
		UserId: "u1", WordId: "w-lapse", QueryCount: 4, Known: false,
		CreatedAt: at.Add(-48 * time.Hour).UnixMilli(), UpdatedAt: at.Add(-48 * time.Hour).UnixMilli(),
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.DB.Create(&repo.UserDict{
		UserId: "u1", WordId: "w-fresh", QueryCount: 1, Known: false,
		CreatedAt: at.UnixMilli(), UpdatedAt: at.UnixMilli(),
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.DB.Create(&schema.ReviewState{
		UserID: "u1", WordID: "w-lapse", Stability: 1, Difficulty: 5, Phase: 2,
		Due: at.Add(-time.Hour).UnixMilli(), LastReview: at.Add(-48 * time.Hour).UnixMilli(),
		Reps: 1, Lapses: 1, LastLapseAt: ptr(at.Add(-48 * time.Hour).UnixMilli()),
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.DB.Create(&schema.DictionaryQuotaUsage{
		UserID: "u1", UTCDay: at.UTC().Format("2006-01-02"), Used: 7,
	}).Error; err != nil {
		t.Fatal(err)
	}
	resolve := &recordingResolver{byWord: map[string]dictionary.Result{
		"serendipity": {ID: "w-lapse", English: "serendipity", Chinese: "意外发现", Pronunciation: "pron", Source: dictionary.SourceLocal},
		"cat":         {ID: "w-fresh", English: "cat", Chinese: "猫", Pronunciation: "pron", Source: dictionary.SourceLocal},
	}}
	h := productionSessionHandler(t, at, stubLanguages{lang: dictionary.LanguageZhHans}, paidTier{}, resolve)

	w := serve(t, h, "u1", http.MethodGet, "/api/me/review/session", "")

	var body struct {
		Cards []cardJSON `json:"cards"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || len(body.Cards) != 2 || body.Cards[0].WordID != "w-lapse" || body.Cards[1].WordID != "w-fresh" {
		t.Fatalf("status %d cards %+v; want due lapse then fresh", w.Code, body.Cards)
	}
	var ud repo.UserDict
	if err := sqlitex.DB.Where("user_id = ? AND word_id = ?", "u1", "w-lapse").First(&ud).Error; err != nil || ud.QueryCount != 4 {
		t.Fatalf("query count %+v, want 4 unchanged", ud)
	}
	var quota schema.DictionaryQuotaUsage
	if err := sqlitex.DB.Where("user_id = ?", "u1").First(&quota).Error; err != nil || quota.Used != 7 {
		t.Fatalf("quota %+v, want used 7", quota)
	}
}

func TestChineseSessionRefillsAfterAnUnrenderableDueWord(t *testing.T) {
	setupSessionDB(t)
	at := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	var want []string
	for i := 0; i < 22; i++ {
		id, english := fmt.Sprintf("w%d", i), fmt.Sprintf("word%d", i)
		chinese, updated := "释义", at.Add(-time.Duration(i)*time.Minute)
		if i == 0 {
			chinese = ""
		}
		if i == 1 {
			updated = at.Add(-24 * time.Hour)
		}
		seedLiveWord(t, id, english, chinese)
		if err := sqlitex.DB.Create(&repo.UserDict{
			UserId: "u1", WordId: id, QueryCount: 1, CreatedAt: updated.UnixMilli(), UpdatedAt: updated.UnixMilli(),
		}).Error; err != nil {
			t.Fatal(err)
		}
		if i >= 1 && i <= 20 {
			want = append(want, fmt.Sprintf(`{"wordId":%q,"english":%q,"chinese":"释义","pronunciation":"pron"}`, id, english))
		}
	}
	for i, id := range []string{"w0", "w1"} {
		if err := sqlitex.DB.Create(&schema.ReviewState{
			UserID: "u1", WordID: id, Due: at.Add(time.Duration(i-2) * time.Hour).UnixMilli(),
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	dict := dictionary.NewService(dictadapters.NewWords(sqlitex.DB), dictadapters.Ecdict{}, reviewAIAccess(false), nil)
	h := productionSessionHandler(t, at, stubLanguages{lang: dictionary.LanguageZhHans}, paidTier{}, dict)
	assertSessionJSON(t, h, `{"ready":21,"cards":[`+strings.Join(want, ",")+`]}`)
}

type reviewWiktionary map[string]dictionary.WiktionaryRecords

func (reviewWiktionary) Available() bool { return true }

func (w reviewWiktionary) Read(_ context.Context, key string) (dictionary.WiktionaryRecords, error) {
	return w[key], nil
}

func assertSessionJSON(t *testing.T, h *Handler, want string) {
	t.Helper()
	w := serve(t, h, "u1", http.MethodGet, "/api/me/review/session", "")
	var got, expected any
	if err := json.Unmarshal([]byte(want), &expected); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || !reflect.DeepEqual(got, expected) {
		t.Fatalf("status %d body %s, want 200 and %s", w.Code, w.Body, want)
	}
}

func TestEnglishSessionUsesWiktionaryWithTheCandidatesIdentity(t *testing.T) {
	setupSessionDB(t)
	seedLiveWord(t, "w-went", "went", "去")
	dict := dictionary.NewService(dictadapters.NewWords(sqlitex.DB), dictadapters.Ecdict{}, nil, reviewWiktionary{
		"went": {
			Forms:   []dictionary.WiktionaryForm{{Lemma: "go", LemmaKey: "go", Tags: []string{"past"}}},
			FormIPA: []dictionary.IPA{{US: "/wɛnt/", UK: "/wɛnt/"}},
		},
		"go": {Entries: []dictionary.WiktionaryEntry{{
			POS: "verb", Senses: []dictionary.WiktionarySense{{Gloss: "to move", Example: "Go home."}},
		}}},
	})
	svc := &fakeService{candidates: []review.Candidate{{WordID: "w-went", English: "went"}}}
	h := NewHandler(svc, dict, stubLanguages{lang: dictionary.LanguageEnglish}, paidTier{}, 10)
	assertSessionJSON(t, h, `{"ready":1,"cards":[{"wordId":"w-went","english":"went","chinese":"","pronunciation":"",
		"lemmaNote":"past tense of go","pronunciationUS":"/wɛnt/","pronunciationUK":"/wɛnt/",
		"senses":[{"pos":"verb","gloss":"to move","example":"Go home."}]}]}`)
}

type reviewAIAccess bool

func (allowed reviewAIAccess) CanUseAI(context.Context, string) (bool, error) {
	return bool(allowed), nil
}

func TestEnglishSessionOnlyUsesStoredDefinitionsWithAIAccess(t *testing.T) {
	setupSessionDB(t)
	seedLiveWord(t, "w1", "cat", "猫")
	seedLiveWord(t, "w2", "dog", "狗")
	store := dictadapters.NewAIEnglishDefinitions(sqlitex.DB)
	row := dictionary.EnglishAIRow{
		WordID: "w1", Senses: []dictionary.Sense{{POS: "noun", Gloss: "a small domesticated mammal"}},
	}
	if inserted, err := store.Insert(context.Background(), row); err != nil || !inserted {
		t.Fatalf("seed English definition: inserted %v, error %v", inserted, err)
	}
	svc := &fakeService{candidates: []review.Candidate{
		{WordID: "w1", English: "cat"},
		{WordID: "w2", English: "dog"},
	}}

	for _, tc := range []struct {
		name    string
		allowed reviewAIAccess
		want    string
	}{
		{"allowed", true, `{"ready":1,"cards":[{"wordId":"w1","english":"cat","chinese":"","pronunciation":"",
			"senses":[{"pos":"noun","gloss":"a small domesticated mammal"}]}]}`},
		{"denied", false, `{"ready":0,"cards":[]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dict := dictionary.NewService(dictadapters.NewWords(sqlitex.DB), dictadapters.Ecdict{}, tc.allowed, reviewWiktionary{})
			dict.UseEnglishAI(store)
			h := NewHandler(svc, dict, stubLanguages{lang: dictionary.LanguageEnglish}, paidTier{}, 10)
			assertSessionJSON(t, h, tc.want)
		})
	}
}

func TestAnswerThroughTheStoreSchedulesEasyInSixteenDays(t *testing.T) {
	setupSessionDB(t)
	at := time.Date(2026, 11, 27, 9, 0, 0, 0, time.UTC)
	seedLiveWord(t, "w1", "cat", "猫")
	if err := sqlitex.DB.Create(&repo.UserDict{
		UserId: "u1", WordId: "w1", QueryCount: 1, UpdatedAt: at.UnixMilli(), CreatedAt: at.UnixMilli(),
	}).Error; err != nil {
		t.Fatal(err)
	}
	h := productionSessionHandler(t, at, stubLanguages{}, paidTier{}, &recordingResolver{})

	w := serve(t, h, "u1", http.MethodPost, "/api/me/review/answers", `{"wordId":"w1","rating":"easy"}`)

	var body map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	wantDue := at.Add(16 * 24 * time.Hour).UTC().Format(time.RFC3339)
	if w.Code != http.StatusOK || body["due"] != wantDue {
		t.Fatalf("status %d body %+v, want due %s", w.Code, body, wantDue)
	}
	// A second answer while not due is refused and writes no second log.
	w2 := serve(t, h, "u1", http.MethodPost, "/api/me/review/answers", `{"wordId":"w1","rating":"easy"}`)
	var logs int64
	sqlitex.DB.Model(&schema.ReviewLog{}).Count(&logs)
	if w2.Code != http.StatusConflict || logs != 1 {
		t.Fatalf("retry status %d logs %d; want 409 and one log", w2.Code, logs)
	}
}

func ptr[T any](v T) *T { return &v }

func seedReviewQueue(t *testing.T, at time.Time, size int) {
	t.Helper()
	for i := 1; i <= size; i++ {
		id := fmt.Sprintf("w%d", i)
		seedLiveWord(t, id, id, "释义")
		stamp := at.Add(-time.Duration(i) * time.Minute).UnixMilli()
		if err := sqlitex.DB.Create(&schema.UserDict{
			UserId: "u1", WordId: id, QueryCount: 1, CreatedAt: stamp, UpdatedAt: stamp,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
}

func postRating(t *testing.T, r http.Handler, wordID string) (int, map[string]any) {
	w := reviewRequest(r, http.MethodPost, "/api/me/review/answers", fmt.Sprintf(`{"wordId":%q,"rating":"easy"}`, wordID))
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Errorf("answer %s: decode %s: %v", wordID, w.Body, err)
	}
	return w.Code, body
}

func assertReviewWrites(t *testing.T, wordID string, want int64) {
	t.Helper()
	for _, model := range []any{&schema.ReviewState{}, &schema.ReviewLog{}} {
		var count int64
		if err := sqlitex.DB.Model(model).Where("user_id = ? AND word_id = ?", "u1", wordID).Count(&count).Error; err != nil || count != want {
			t.Fatalf("%T for %s: count %d, want %d, error %v", model, wordID, count, want, err)
		}
	}
}

func TestFreeAnswersRaceForTheTenthCard(t *testing.T) {
	setupSessionDB(t)
	at := time.Date(2026, 11, 27, 23, 59, 59, 0, time.UTC)
	seedReviewQueue(t, at, 11)
	h := productionSessionHandler(t, at, stubLanguages{}, freeTier{}, nil)
	r := reviewRouter(h, "u1")

	for i := 1; i <= 9; i++ {
		id := fmt.Sprintf("w%d", i)
		status, body := postRating(t, r, id)
		if status != http.StatusOK || body["dailyLimit"] != float64(10) || body["remaining"] != float64(10-i) {
			t.Fatalf("answer %s: status %d body %v", id, status, body)
		}
		assertReviewWrites(t, id, 1)
	}

	start := make(chan struct{})
	type result struct {
		id     string
		status int
		body   map[string]any
	}
	results := make(chan result, 2)
	for _, id := range []string{"w10", "w11"} {
		go func() {
			<-start
			status, body := postRating(t, r, id)
			results <- result{id, status, body}
		}()
	}
	close(start)
	accepted := 0
	for range 2 {
		got := <-results
		switch got.status {
		case http.StatusOK:
			accepted++
			if got.body["wordId"] != got.id || got.body["due"] != "2026-12-13T23:59:59Z" ||
				got.body["dailyLimit"] != float64(10) || got.body["remaining"] != float64(0) {
				t.Errorf("last accepted answer: %v", got.body)
			}
			assertReviewWrites(t, got.id, 1)
		case http.StatusTooManyRequests:
			if got.body["code"] != "review_daily_limit_reached" {
				t.Errorf("refused answer: %v", got.body)
			}
			assertReviewWrites(t, got.id, 0)
		default:
			t.Errorf("answer %s: status %d body %v", got.id, got.status, got.body)
		}
	}
	if accepted != 1 {
		t.Fatalf("accepted %d concurrent answers, want 1", accepted)
	}
}

func TestReviewAllowanceUsesTodaysSurvivingAnswersAcrossTiers(t *testing.T) {
	setupSessionDB(t)
	at := time.Date(2026, 11, 28, 7, 59, 59, 0, time.FixedZone("UTC+8", 8*60*60))
	seedReviewQueue(t, at, 6)
	seedLiveWord(t, "lookup", "lookup", "释义")
	now := at.Add(-2 * time.Hour)
	db := sqlitex.DB
	svc := review.NewService(reviewadapters.NewStore(db), func() time.Time { return now })
	if _, _, err := svc.RecordLookup(context.Background(), "u1", "lookup", string(review.SourcePopover)); err != nil {
		t.Fatal(err)
	}
	now = at
	dict := dictionary.NewService(dictadapters.NewWords(db), dictadapters.Ecdict{}, reviewAIAccess(false), nil)
	h := NewHandler(svc, dict, stubLanguages{lang: dictionary.LanguageZhHans}, freeTier{}, 2)
	r := reviewRouter(h, "u1")

	session := func(ready int, allowance string, ids ...string) {
		t.Helper()
		var cards []string
		for _, id := range ids {
			cards = append(cards, fmt.Sprintf(`{"wordId":%q,"english":%q,"chinese":"释义","pronunciation":"pron"}`, id, id))
		}
		assertSessionJSON(t, h, fmt.Sprintf(`{"ready":%d,"cards":[%s]%s}`, ready, strings.Join(cards, ","), allowance))
	}

	answer := func(id string, remaining *int) {
		t.Helper()
		status, body := postRating(t, r, id)
		if status != http.StatusOK || body["wordId"] != id || body["due"] == nil {
			t.Fatalf("answer %s: status %d body %v", id, status, body)
		}
		_, hasLimit := body["dailyLimit"]
		_, hasRemaining := body["remaining"]
		if remaining == nil {
			if hasLimit || hasRemaining {
				t.Fatalf("unlimited answer %s included allowance %v", id, body)
			}
		} else if body["dailyLimit"] != float64(2) || body["remaining"] != float64(*remaining) {
			t.Fatalf("answer %s: want %d of 2 left, got %v", id, *remaining, body)
		}
	}

	session(6, `,"dailyLimit":2,"remaining":2`, "w1", "w2")
	answer("w1", ptr(1))

	h.tiers = paidTier{}
	answer("w2", nil)
	session(4, "", "w3", "w4", "w5", "w6")
	answer("w3", nil)

	h.tiers = unknownTier{}
	session(3, "", "w4", "w5", "w6")
	answer("w4", nil)

	h.tiers = freeTier{}
	session(2, `,"dailyLimit":2,"remaining":0`)
	status, body := postRating(t, r, "w5")
	if status != http.StatusTooManyRequests || body["code"] != "review_daily_limit_reached" {
		t.Fatalf("answer after returning to free: status %d body %v", status, body)
	}
	assertReviewWrites(t, "w5", 0)

	for _, id := range []string{"w1", "w2", "w3"} {
		if err := wordlist.NewWordList(db).Remove(context.Background(), "u1", id); err != nil {
			t.Fatal(err)
		}
	}
	session(2, `,"dailyLimit":2,"remaining":1`, "w5")
	answer("w5", ptr(0))

	now = now.Add(time.Second)
	session(1, `,"dailyLimit":2,"remaining":2`, "w6")
	answer("w6", ptr(1))
}

func TestReviewFailsWhenFreeUsageCannotBeRead(t *testing.T) {
	setupSessionDB(t)
	at := time.Date(2026, 11, 27, 9, 0, 0, 0, time.UTC)
	seedReviewQueue(t, at, 1)
	h := productionSessionHandler(t, at, stubLanguages{lang: dictionary.LanguageZhHans}, freeTier{}, &recordingResolver{})
	if err := sqlitex.DB.Exec("ALTER TABLE review_logs RENAME TO unavailable_logs").Error; err != nil {
		t.Fatal(err)
	}
	get := serve(t, h, "u1", http.MethodGet, "/api/me/review/session", "")
	post, _ := postRating(t, reviewRouter(h, "u1"), "w1")
	if get.Code != http.StatusInternalServerError || post != http.StatusInternalServerError {
		t.Fatalf("failed usage reads: GET %d POST %d, want 500 for both", get.Code, post)
	}
	if err := sqlitex.DB.Exec("ALTER TABLE unavailable_logs RENAME TO review_logs").Error; err != nil {
		t.Fatal(err)
	}
	assertReviewWrites(t, "w1", 0)
}
