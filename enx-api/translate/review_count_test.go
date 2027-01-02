package translate

import (
	"encoding/json"
	"net/http"
	"testing"

	"enx-api/ecdict"
	"enx-api/ecdict/ecdicttest"
	"enx-api/schema"
	"enx-api/utils/sqlitex"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// Tests for the per-user review state translateWord answers with (#22):
// user_dicts.QueryCount drives the review bucket and so the underline colour
// in enx-chrome.

type stardictRow = ecdicttest.Row

// setupEcdictWith opens a throwaway on-disk stardict holding rows, so the
// ECDICT fallback returns real entries.
func setupEcdictWith(t *testing.T, rows ...stardictRow) {
	t.Helper()
	ecdict.Init(ecdicttest.Create(t, rows...))
	t.Cleanup(func() { ecdict.Init("") })
}

// setupReviewTest gives each test an empty in-memory DB, an ECDICT holding
// rows, and quota counting with no limit, so no lookup is ever 429'd.
func setupReviewTest(t *testing.T, rows ...stardictRow) {
	t.Helper()
	setupQuotaTestDB(t)
	setupEcdictWith(t, rows...)
	gin.SetMode(gin.TestMode)
}

func seedWord(t *testing.T, english string) string {
	t.Helper()
	zh := "释义"
	id := uuid.NewString()
	if err := sqlitex.DB.Create(&schema.Word{
		Id: id, English: english, Chinese: &zh, CreatedAt: 1, UpdatedAt: 1,
	}).Error; err != nil {
		t.Fatalf("seed word %q: %v", english, err)
	}
	return id
}

func seedUserDict(t *testing.T, userID, wordID string, queryCount int, known bool) {
	t.Helper()
	if err := sqlitex.DB.Create(&schema.UserDict{
		UserId: userID, WordId: wordID, QueryCount: queryCount,
		Known: known, CreatedAt: 1, UpdatedAt: 1,
	}).Error; err != nil {
		t.Fatalf("seed user_dict: %v", err)
	}
}

// userDictRow returns the user's row for wordID; found is false when none exists.
func userDictRow(t *testing.T, userID, wordID string) (row schema.UserDict, found bool) {
	t.Helper()
	var rows []schema.UserDict
	if err := sqlitex.DB.Where("user_id = ? AND word_id = ?", userID, wordID).Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) == 0 {
		return schema.UserDict{}, false
	}
	return rows[0], true
}

func wordIDByEnglish(t *testing.T, english string) string {
	t.Helper()
	var w schema.Word
	if err := sqlitex.DB.Where("english = ?", english).First(&w).Error; err != nil {
		t.Fatalf("words row %q: %v", english, err)
	}
	return w.Id
}

func countUserDicts(t *testing.T, userID string) int64 {
	t.Helper()
	var n int64
	if err := sqlitex.DB.Model(&schema.UserDict{}).Where("user_id = ?", userID).Count(&n).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

type lookupResponse struct {
	Id        string
	English   string
	Chinese   string
	LoadCount int
	Known     bool
}

func lookup(t *testing.T, raw, userID string) lookupResponse {
	t.Helper()
	c, w := translateCtx(raw, userID)
	newTestHandler().translateWord(c, raw)
	if w.Code != http.StatusOK {
		t.Fatalf("lookup %q: got %d, want 200 (body=%s)", raw, w.Code, w.Body.String())
	}
	var resp lookupResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode %q: %v (body=%s)", raw, err, w.Body.String())
	}
	return resp
}

func assertReview(t *testing.T, userID, wordID string, wantCount int, wantKnown bool) {
	t.Helper()
	row, found := userDictRow(t, userID, wordID)
	if !found {
		t.Fatalf("user_dicts row for %s missing", wordID)
	}
	if row.QueryCount != wantCount || row.Known != wantKnown {
		t.Fatalf("user_dicts: got query_count=%d known=%v, want %d/%v",
			row.QueryCount, row.Known, wantCount, wantKnown)
	}
}

func assertResponse(t *testing.T, resp lookupResponse, wantID string, wantCount int, wantKnown bool) {
	t.Helper()
	if resp.Id != wantID || resp.LoadCount != wantCount || resp.Known != wantKnown {
		t.Fatalf("response: got id=%q LoadCount=%d Known=%v, want %q/%d/%v",
			resp.Id, resp.LoadCount, resp.Known, wantID, wantCount, wantKnown)
	}
}

// The lookup GET reads the review state and never writes it (ADR-059
// Decision 3): POST /api/me/word-lookups is the only thing that adds to the
// query count, so a retried GET can't move a word's review bucket.

func TestLookupAnswersWithTheCurrentReviewStateAndLeavesItAlone(t *testing.T) {
	setupReviewTest(t)
	id := seedWord(t, "serendipity")
	seedUserDict(t, "u1", id, 3, true)

	resp := lookup(t, "serendipity", "u1")

	assertResponse(t, resp, id, 3, true)
	assertReview(t, "u1", id, 3, true)
}

func TestRepeatedLookupsLeaveTheQueryCountUnchanged(t *testing.T) {
	setupReviewTest(t)
	id := seedWord(t, "serendipity")
	seedUserDict(t, "u1", id, 3, false)

	lookup(t, "serendipity", "u1")
	resp := lookup(t, "serendipity", "u1")

	assertResponse(t, resp, id, 3, false)
	assertReview(t, "u1", id, 3, false)
}

func TestLookupOfANeverLookedUpWordWritesNoReviewRow(t *testing.T) {
	setupReviewTest(t)
	id := seedWord(t, "serendipity")

	resp := lookup(t, "serendipity", "u1")

	assertResponse(t, resp, id, 0, false)
	if n := countUserDicts(t, "u1"); n != 0 {
		t.Fatalf("user_dicts rows: got %d, want 0", n)
	}
}

// The local words lookup falls back to a case-insensitive match; the review
// state is the stored word's, not what the user typed.
func TestLookupIsCaseInsensitive(t *testing.T) {
	setupReviewTest(t)
	id := seedWord(t, "serendipity")
	seedUserDict(t, "u1", id, 2, false)

	resp := lookup(t, "Serendipity", "u1")

	assertResponse(t, resp, id, 2, false)
}

func TestLookupReadsOnlyTheCallersReviewState(t *testing.T) {
	setupReviewTest(t)
	id := seedWord(t, "serendipity")
	seedUserDict(t, "u2", id, 7, true)

	resp := lookup(t, "serendipity", "u1")

	assertResponse(t, resp, id, 0, false)
	assertReview(t, "u2", id, 7, true)
}

func TestEcdictFillCachesTheWordWithoutAReviewRow(t *testing.T) {
	setupReviewTest(t, stardictRow{Word: "quixotic", Sw: "quixotic", Phonetic: "kwɪkˈsɒtɪk", Translation: "a. 不切实际的"})

	resp := lookup(t, "quixotic", "u1")

	id := wordIDByEnglish(t, "quixotic")
	assertResponse(t, resp, id, 0, false)
	if resp.Chinese != "a. 不切实际的" {
		t.Fatalf("chinese: got %q", resp.Chinese)
	}
	if n := countUserDicts(t, "u1"); n != 0 {
		t.Fatalf("user_dicts rows: got %d, want 0", n)
	}
}

func TestMissInBothSourcesWritesNoReviewRow(t *testing.T) {
	setupReviewTest(t)

	resp := lookup(t, "zzxqv", "u1")

	if resp.Id != "" {
		t.Fatalf("id: got %q, want empty", resp.Id)
	}
	if n := countUserDicts(t, "u1"); n != 0 {
		t.Fatalf("user_dicts rows: got %d, want 0", n)
	}
}

// Looking up an inflected form that is itself a headword ("ran") answers
// with that form's own id and review state (#959: no exchange remapping to
// another headword).
func TestInflectedHeadwordAnswersWithItsOwnIdAndReviewState(t *testing.T) {
	setupReviewTest(t,
		stardictRow{Word: "run", Sw: "run", Translation: "v. 跑", Exchange: "p:ran/d:run/i:running/3:runs"},
		stardictRow{Word: "ran", Sw: "ran", Translation: "v. 跑（过去式）"},
	)
	id := seedWord(t, "ran")
	seedUserDict(t, "u1", id, 5, true)

	resp := lookup(t, "ran", "u1")

	assertResponse(t, resp, id, 5, true)
	assertReview(t, "u1", id, 5, true)
}
