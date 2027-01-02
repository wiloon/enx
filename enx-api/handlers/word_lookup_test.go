package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"enx-api/config"
	"enx-api/dictionary"
	"enx-api/dictionary/adapters"
	dictionaryhttp "enx-api/dictionary/httpapi"
	entadapters "enx-api/entitlement/adapters"
	"enx-api/review"
	reviewadapters "enx-api/review/adapters"
	"enx-api/schema"
	"enx-api/utils/sqlitex"

	"github.com/gin-gonic/gin"
)

type wordLookupResponse struct {
	QueryCount int  `json:"queryCount"`
	Known      bool `json:"known"`
}

// defaultLookupQuota is generous enough that no test reaches it by accident.
var defaultLookupQuota = config.StripeQuota{DictionaryLookupDailyFree: 200, DictionaryLookupDailyPaid: 20000}

// sendWordLookup sends POST /api/me/word-lookups with body as userID to the
// production wiring, metered with limits, and returns the recorder.
func sendWordLookup(t *testing.T, limits config.StripeQuota, userID, body string) *httptest.ResponseRecorder {
	t.Helper()
	meter := dictionary.NewQuotaMeter(adapters.NewQuotaUsage(sqlitex.DB), entadapters.NewBilling(sqlitex.DB, nil), limits, time.Now)
	reviews := review.NewService(reviewadapters.NewStore(sqlitex.DB), time.Now)
	h := NewWordLookupHandlerWithQuotaTiers(dictionary.NewWordLookups(adapters.WordLookupRecords{}, reviews, meter, adapters.LookupEvents{}, time.Now), entadapters.NewBilling(sqlitex.DB, nil))
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("user_id", userID) })
	router.POST("/api/me/word-lookups", h.Record)

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/me/word-lookups", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(w, req)
	return w
}

// postWordLookup sends POST /api/me/word-lookups with body as userID and
// returns the status and the decoded body.
func postWordLookup(t *testing.T, userID, body string) (int, wordLookupResponse) {
	t.Helper()
	w := sendWordLookup(t, defaultLookupQuota, userID, body)
	var resp wordLookupResponse
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode %s: %v", w.Body.String(), err)
		}
	}
	return w.Code, resp
}

func lookupOutcomes(t *testing.T, userID string) []string {
	t.Helper()
	var outcomes []string
	if err := sqlitex.DB.Model(&schema.LookupEvent{}).Where("user_id = ?", userID).Order("rowid").Pluck("outcome", &outcomes).Error; err != nil {
		t.Fatal(err)
	}
	return outcomes
}

// useQuota uses n of userID's quota for today.
func useQuota(t *testing.T, userID string, n int64) {
	t.Helper()
	if err := sqlitex.DB.Create(&schema.DictionaryQuotaUsage{
		UserID: userID, UTCDay: time.Now().UTC().Format("2006-01-02"), Used: n,
	}).Error; err != nil {
		t.Fatalf("seed quota usage: %v", err)
	}
}

// quotaUsage is userID's quota row for today.
func quotaUsage(t *testing.T, userID string) schema.DictionaryQuotaUsage {
	t.Helper()
	var rows []schema.DictionaryQuotaUsage
	if err := sqlitex.DB.Where("user_id = ? AND utc_day = ?", userID, time.Now().UTC().Format("2006-01-02")).Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) == 0 {
		return schema.DictionaryQuotaUsage{}
	}
	return rows[0]
}

func recordLookupOf(t *testing.T, userID, wordID string) wordLookupResponse {
	t.Helper()
	code, resp := postWordLookup(t, userID, `{"wordId":"`+wordID+`"}`)
	if code != http.StatusOK {
		t.Fatalf("POST lookup of %s: got %d, want 200", wordID, code)
	}
	return resp
}

func seedReview(t *testing.T, userID, wordID string, queryCount int, known bool) {
	t.Helper()
	if err := sqlitex.DB.Create(&schema.UserDict{
		UserId: userID, WordId: wordID, QueryCount: queryCount,
		Known: known, CreatedAt: 1, UpdatedAt: 1,
	}).Error; err != nil {
		t.Fatalf("seed user_dict: %v", err)
	}
}

func reviewOf(t *testing.T, userID, wordID string) (queryCount int, known bool, found bool) {
	t.Helper()
	var rows []schema.UserDict
	if err := sqlitex.DB.Where("user_id = ? AND word_id = ?", userID, wordID).Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) == 0 {
		return 0, false, false
	}
	return rows[0].QueryCount, rows[0].Known, true
}

type failingLanguages struct{}

func (failingLanguages) ExplanationLanguage(context.Context, string) (dictionary.Language, error) {
	return "", errors.New("db down")
}

type okRecorder struct{}

func (okRecorder) Record(context.Context, string, string, string) (int, bool, error) {
	return 2, false, nil
}

// ADR-129: the lookup is recorded even when the explanation language cannot be
// read; the response then names none.
func TestWordLookupOmitsAnUnreadableExplanationLanguage(t *testing.T) {
	h := NewWordLookupHandlerWithQuotaTiers(okRecorder{}, entadapters.NewBilling(sqlitex.DB, nil)).WithExplanationLanguages(failingLanguages{})
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("user_id", "u1") })
	router.POST("/api/me/word-lookups", h.Record)
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/me/word-lookups", strings.NewReader(`{"wordId":"w1"}`))
	req.Header.Set("Content-Type", "application/json")

	router.ServeHTTP(w, req)

	if body := w.Body.String(); w.Code != http.StatusOK || body != `{"known":false,"queryCount":2}` {
		t.Fatalf("got %d %s, want the count with no explanationLanguage", w.Code, body)
	}
}

func TestWordLookupFirstTimeStartsTheQueryCountAtOne(t *testing.T) {
	setupKnownTest(t)
	id := seedKnownWord(t, "serendipity")

	resp := recordLookupOf(t, "u1", id)

	if resp.QueryCount != 1 || resp.Known {
		t.Fatalf("response %+v, want queryCount 1, not known", resp)
	}
	if qc, ac, _ := reviewOf(t, "u1", id); qc != 1 || ac {
		t.Fatalf("user_dicts %d/%v, want 1/false", qc, ac)
	}
}

func TestWordLookupKeepsAccumulating(t *testing.T) {
	setupKnownTest(t)
	id := seedKnownWord(t, "serendipity")
	seedReview(t, "u1", id, 3, false)

	recordLookupOf(t, "u1", id)
	resp := recordLookupOf(t, "u1", id)

	if resp.QueryCount != 5 {
		t.Fatalf("queryCount %d, want 5", resp.QueryCount)
	}
}

// A known word looked up again goes back into review; its count carries on
// and is never reset (ADR-059 Decision 3).
func TestWordLookupOfAKnownWordClearsKnownAndKeepsTheCount(t *testing.T) {
	setupKnownTest(t)
	id := seedKnownWord(t, "serendipity")
	seedReview(t, "u1", id, 7, true)

	resp := recordLookupOf(t, "u1", id)

	if resp.QueryCount != 8 || resp.Known {
		t.Fatalf("response %+v, want queryCount 8, not known", resp)
	}
}

func TestWordLookupOnlyTouchesTheCallersRow(t *testing.T) {
	setupKnownTest(t)
	id := seedKnownWord(t, "serendipity")
	seedReview(t, "u2", id, 7, true)

	recordLookupOf(t, "u1", id)

	if qc, ac, _ := reviewOf(t, "u2", id); qc != 7 || !ac {
		t.Fatalf("another user's row %d/%v, want 7/true untouched", qc, ac)
	}
}

func TestWordLookupOfAnUnknownWordIs404AndNotCharged(t *testing.T) {
	setupKnownTest(t)

	code, _ := postWordLookup(t, "u1", `{"wordId":"no-such-word"}`)

	if code != http.StatusNotFound {
		t.Fatalf("got %d, want 404", code)
	}
	if _, _, found := reviewOf(t, "u1", "no-such-word"); found {
		t.Fatal("a user_dicts row was written for a word that does not exist")
	}
	if got := lookupOutcomes(t, "u1"); len(got) != 0 {
		t.Fatalf("lookup events %v, want none", got)
	}
	if u := quotaUsage(t, "u1"); u.Used != 0 || u.Rejected != 0 {
		t.Fatalf("quota %+v, want nothing charged", u)
	}
}

func TestWordLookupRejectsARequestWithoutAWordID(t *testing.T) {
	setupKnownTest(t)

	for _, body := range []string{`{}`, `{"wordId":""}`, `not json`} {
		if code, _ := postWordLookup(t, "u1", body); code != http.StatusBadRequest {
			t.Errorf("body %s: got %d, want 400", body, code)
		}
	}
}

func TestWordLookupRejectsAnUnauthenticatedRequest(t *testing.T) {
	setupKnownTest(t)
	id := seedKnownWord(t, "serendipity")

	if code, _ := postWordLookup(t, "", `{"wordId":"`+id+`"}`); code != http.StatusUnauthorized {
		t.Fatalf("got %d, want 401", code)
	}
}

// ADR-079 Decision 1: every click-to-lookup POST charges one and writes one
// lookup event, whatever fromCache says; the field is ignored.
func TestWordLookupChargesOneAndWritesOneEvent(t *testing.T) {
	for name, body := range map[string]string{
		"no fromCache":    `{"wordId":"%s"}`,
		"fromCache false": `{"wordId":"%s","fromCache":false}`,
		"fromCache true":  `{"wordId":"%s","fromCache":true}`,
	} {
		t.Run(name, func(t *testing.T) {
			setupKnownTest(t)
			id := seedKnownWord(t, "serendipity")

			code, resp := postWordLookup(t, "u1", strings.Replace(body, "%s", id, 1))

			if code != http.StatusOK || resp.QueryCount != 1 {
				t.Fatalf("got %d %+v, want 200 with queryCount 1", code, resp)
			}
			if got := lookupOutcomes(t, "u1"); len(got) != 1 || got[0] != "allowed" {
				t.Fatalf("lookup events %v, want [allowed]", got)
			}
			if u := quotaUsage(t, "u1"); u.Used != 1 {
				t.Fatalf("quota used %d, want 1", u.Used)
			}
		})
	}
}

func TestWordLookupOverQuotaIs429WithoutACountOrAnEvent(t *testing.T) {
	setupKnownTest(t)
	id := seedKnownWord(t, "serendipity")
	seedReview(t, "u1", id, 3, false)
	useQuota(t, "u1", 1)
	limits := config.StripeQuota{DictionaryLookupDailyFree: 1, DictionaryLookupDailyPaid: 20000}

	w := sendWordLookup(t, limits, "u1", `{"wordId":"`+id+`"}`)

	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("got %d, want 429 (body=%s)", w.Code, w.Body.String())
	}
	if qc, _, _ := reviewOf(t, "u1", id); qc != 3 {
		t.Fatalf("query count %d, want 3 unchanged", qc)
	}
	if got := lookupOutcomes(t, "u1"); len(got) != 0 {
		t.Fatalf("lookup events %v, want none", got)
	}
	if u := quotaUsage(t, "u1"); u.Used != 1 || u.Rejected != 1 {
		t.Fatalf("quota %+v, want used 1 and rejected 1", u)
	}
}

// The extension handles both 429s alike, so the body must be the lookup
// GET's (dictionaryhttp.RespondQuotaExceeded).
func TestWordLookupOverQuotaAnswersTheLookupGETs429Body(t *testing.T) {
	setupKnownTest(t)
	id := seedKnownWord(t, "serendipity")
	useQuota(t, "u1", 1)
	limits := config.StripeQuota{DictionaryLookupDailyFree: 1, DictionaryLookupDailyPaid: 20000}

	w := sendWordLookup(t, limits, "u1", `{"wordId":"`+id+`"}`)

	want := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(want)
	dictionaryhttp.RespondQuotaExceeded(c, "u1", entadapters.NewBilling(sqlitex.DB, nil))
	if w.Code != want.Code || w.Body.String() != want.Body.String() {
		t.Fatalf("got %d %s, want %d %s", w.Code, w.Body.String(), want.Code, want.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body %q: %v", w.Body.String(), err)
	}
	if body["code"] != "lookup_quota_exceeded" {
		t.Fatalf("code = %v, want lookup_quota_exceeded", body["code"])
	}
}

type errRecorder struct{ err error }

func (r errRecorder) Record(context.Context, string, string, string) (int, bool, error) {
	return 0, false, r.err
}

type quotaSubscriber struct {
	active   bool
	err      error
	topup    int64
	topupErr error
}

func (s quotaSubscriber) TopupBalance(context.Context, string) (int64, error) {
	return s.topup, s.topupErr
}

func (s quotaSubscriber) IsActiveSubscriber(context.Context, string) (bool, error) {
	return s.active, s.err
}

func TestWordLookupQuotaResponseUsesInjectedSubscription(t *testing.T) {
	const upgradeMessage = "Daily dictionary lookup limit reached. Upgrade to Catglish Pro for a much higher daily limit."
	const supportMessage = "Daily dictionary lookup limit reached. That is unusually high for a paid account -- please contact support."
	const neutralMessage = "Daily dictionary lookup limit reached. Please try again tomorrow."
	for _, tc := range []struct {
		name   string
		sub    quotaSubscriber
		want   string
		upsell bool
	}{
		{"subscriber", quotaSubscriber{active: true}, supportMessage, false},
		{"free", quotaSubscriber{}, upgradeMessage, true},
		{"lookup error", quotaSubscriber{err: errors.New("db down")}, neutralMessage, false},
		{"top-up only", quotaSubscriber{topup: 1}, supportMessage, false},
		{"balance read error", quotaSubscriber{topupErr: errors.New("db down")}, neutralMessage, false},
	} {
		h := NewWordLookupHandlerWithQuotaTiers(errRecorder{dictionary.ErrQuotaExceeded}, tc.sub)
		r := gin.New()
		r.Use(func(c *gin.Context) { c.Set("user_id", "u1") })
		r.POST("/", h.Record)
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"wordId":"w1"}`))
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(w, req)
		if w.Code != http.StatusTooManyRequests {
			t.Fatalf("%s: got %d %s, want 429", tc.name, w.Code, w.Body)
		}
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatalf("%s: decode body %q: %v", tc.name, w.Body.String(), err)
		}
		if body["code"] != "lookup_quota_exceeded" || body["message"] != tc.want {
			t.Fatalf("%s: got %s, want code lookup_quota_exceeded and message %q", tc.name, w.Body, tc.want)
		}
		upgrade, present := body["upgrade"]
		if tc.upsell && upgrade != true {
			t.Fatalf("%s: upgrade = %v, want true", tc.name, upgrade)
		}
		if !tc.upsell && present {
			t.Fatalf("%s: upgrade present: %s", tc.name, w.Body.String())
		}
	}
}

func TestWordLookupRecorderFailureReturns500WithoutLeakingTheError(t *testing.T) {
	h := NewWordLookupHandlerWithQuotaTiers(errRecorder{errors.New("disk I/O error")}, entadapters.NewBilling(sqlitex.DB, nil))
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set("user_id", "u1") })
	r.POST("/", h.Record)
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"wordId":"w1"}`))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("got %d, want 500: %s", w.Code, w.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body %q: %v", w.Body.String(), err)
	}
	want := map[string]any{"success": false, "message": "Failed to record the lookup"}
	if len(body) != len(want) || body["success"] != want["success"] || body["message"] != want["message"] {
		t.Fatalf("body %v, want %v", body, want)
	}
	if strings.Contains(w.Body.String(), "disk I/O error") {
		t.Fatalf("raw error leaked into the response: %s", w.Body.String())
	}
}
func (quotaSubscriber) BetaBalance(context.Context, string) (int64, error) { return 0, nil }
