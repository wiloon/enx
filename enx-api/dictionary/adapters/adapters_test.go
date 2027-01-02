package adapters

import (
	"context"
	"errors"
	"testing"

	"enx-api/dictionary"
	"enx-api/ecdict"
	"enx-api/ecdict/ecdicttest"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

func setupWordsDB(t *testing.T) *gorm.DB {
	t.Helper()
	return sqlitextest.Open(t)
}

func seedWord(t *testing.T, db *gorm.DB, english, chinese string) string {
	t.Helper()
	id := uuid.NewString()
	if err := db.Create(&sqlitex.Word{
		Id: id, English: english, Chinese: &chinese, CreatedAt: 1, UpdatedAt: 1,
	}).Error; err != nil {
		t.Fatal(err)
	}
	return id
}

// setupEcdict opens a throwaway stardict holding rows ({word, sw, phonetic,
// translation, exchange}).
func setupEcdict(t *testing.T, rows ...[5]string) {
	t.Helper()
	var rs []ecdicttest.Row
	for _, r := range rows {
		rs = append(rs, ecdicttest.Row{Word: r[0], Sw: r[1], Phonetic: r[2], Translation: r[3], Exchange: r[4]})
	}
	ecdict.Init(ecdicttest.Create(t, rs...))
	t.Cleanup(func() { ecdict.Init("") })
}

func TestWordsTableFind(t *testing.T) {
	db := setupWordsDB(t)
	id := seedWord(t, db, "serendipity", "机缘巧合")
	ctx := context.Background()

	for _, english := range []string{"serendipity", "Serendipity"} {
		gotID, entry, ok, err := NewWords(db).Find(ctx, english, false)
		if err != nil || !ok || gotID != id || entry.Chinese != "机缘巧合" {
			t.Fatalf("Find(%q) = %q, %+v, %v, %v; want row %s", english, gotID, entry, ok, err, id)
		}
	}
	if _, _, ok, err := NewWords(db).Find(ctx, "zzxqv", false); ok || err != nil {
		t.Fatalf("Find(zzxqv): ok=%v err=%v, want a clean miss", ok, err)
	}
}

// #1037: a failed words read is an error, never a miss, or Resolve would go
// on to ECDICT and paid AI fallback though the local dictionary was unread.
func TestWordsTableFindReportsAFailedReadAsAnError(t *testing.T) {
	db := setupWordsDB(t)
	seedWord(t, db, "serendipity", "机缘巧合")
	raw, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	for _, includeAI := range []bool{false, true} {
		id, _, ok, err := NewWords(db).Find(context.Background(), "serendipity", includeAI)
		if err == nil || ok || id != "" {
			t.Errorf("Find(includeAI=%v) on a closed database = %q, ok=%v, err=%v; want an error", includeAI, id, ok, err)
		}
	}
}

// seedWordFrom seeds a words row with an explicit source and admin-edit mark.
func seedWordFrom(t *testing.T, db *gorm.DB, english, chinese, source string, editedAt *int64) string {
	t.Helper()
	id := uuid.NewString()
	if err := db.Create(&sqlitex.Word{
		Id: id, English: english, Chinese: &chinese, CreatedAt: 1, UpdatedAt: 1,
		Source: source, AdminEditedAt: editedAt,
	}).Error; err != nil {
		t.Fatal(err)
	}
	return id
}

// ADR-045 Decision 6: AI-made rows are left out of the query for users who
// can't use AI, until an admin has edited them.
func TestWordsTableFindHidesUneditedAIRowsUnlessIncluded(t *testing.T) {
	db := setupWordsDB(t)
	edited := int64(1700000000000)
	ecdictID := seedWordFrom(t, db, "serendipity", "机缘巧合", "ecdict", nil)
	aiID := seedWordFrom(t, db, "rizzler", "很有魅力的人", "ai", nil)
	editedAIID := seedWordFrom(t, db, "doomscroll", "刷坏消息", "ai", &edited)
	editedECDICTID := seedWordFrom(t, db, "gist", "要点", "ecdict", &edited)
	ctx := context.Background()

	for _, tc := range []struct {
		word      string
		includeAI bool
		wantID    string // "" = not visible
		wantAI    bool
	}{
		{"serendipity", false, ecdictID, false},
		{"serendipity", true, ecdictID, false},
		{"rizzler", false, "", false},
		{"rizzler", true, aiID, true},
		{"Rizzler", true, aiID, true},
		{"doomscroll", false, editedAIID, true},
		{"doomscroll", true, editedAIID, true},
		{"gist", false, editedECDICTID, false},
	} {
		id, entry, ok, err := NewWords(db).Find(ctx, tc.word, tc.includeAI)
		if err != nil {
			t.Fatal(err)
		}
		if ok != (tc.wantID != "") || id != tc.wantID {
			t.Errorf("Find(%q, includeAI=%v) = %q, ok=%v; want id %q", tc.word, tc.includeAI, id, ok, tc.wantID)
			continue
		}
		if ok && (entry.Origin == dictionary.OriginAI) != tc.wantAI {
			t.Errorf("Find(%q, includeAI=%v).Origin = %q, wantAI=%v", tc.word, tc.includeAI, entry.Origin, tc.wantAI)
		}
	}
}

func TestWordsTableAddReturnsExistingRowForCachedHeadword(t *testing.T) {
	db := setupWordsDB(t)
	ctx := context.Background()

	id, err := NewWords(db).Add(ctx, dictionary.Entry{English: "run", Chinese: "v. 跑"})
	if err != nil || id == "" {
		t.Fatalf("first Add: %q, %v", id, err)
	}
	again, err := NewWords(db).Add(ctx, dictionary.Entry{English: "run", Chinese: "v. 跑"})
	if err != nil || again != id {
		t.Fatalf("second Add: %q, %v; want the existing id %s", again, err, id)
	}
}

func TestEcdictLookup(t *testing.T) {
	setupEcdict(t,
		[5]string{"run", "run", "rʌn", "v. 跑", "p:ran/d:run/i:running/3:runs"},
		[5]string{"ran", "ran", "ræn", "v. 跑（过去式）", ""},
		[5]string{"U.S.", "us", "", "美国", ""},
	)
	ctx := context.Background()

	if !(Ecdict{}).Available() {
		t.Fatal("Available() = false with a database configured")
	}
	wantRun := dictionary.Entry{English: "run", Chinese: "v. 跑", Pronunciation: "rʌn", Exchange: "p:ran/d:run/i:running/3:runs"}
	for _, english := range []string{"run", "RUN"} {
		if got, err := (Ecdict{}).Lookup(ctx, english); err != nil || got != wantRun {
			t.Fatalf("Lookup(%q) = %+v, %v; want %+v", english, got, err, wantRun)
		}
	}
	// Inflected forms that are headwords match as themselves (#959).
	wantRan := dictionary.Entry{English: "ran", Chinese: "v. 跑（过去式）", Pronunciation: "ræn"}
	if got, err := (Ecdict{}).Lookup(ctx, "ran"); err != nil || got != wantRan {
		t.Fatalf("Lookup(ran) = %+v, %v; want %+v", got, err, wantRan)
	}
	wantUS := dictionary.Entry{English: "U.S.", Chinese: "美国"}
	if got, err := (Ecdict{}).Lookup(ctx, "us"); err != nil || got != wantUS {
		t.Fatalf("Lookup(us) = %+v, %v; want %+v via sw", got, err, wantUS)
	}
	// Exchange-only forms and true misses are ErrNotInDictionary.
	for _, english := range []string{"running", "zzxqv"} {
		if _, err := (Ecdict{}).Lookup(ctx, english); !errors.Is(err, dictionary.ErrNotInDictionary) {
			t.Fatalf("Lookup(%q) = %v, want ErrNotInDictionary", english, err)
		}
	}
}

// A lookup the caller abandoned surfaces as the context error (labelled "error").
func TestEcdictLookupFailures(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	setupEcdict(t, [5]string{"run", "run", "", "v. 跑", ""})
	if _, err := (Ecdict{}).Lookup(ctx, "zzxqv"); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled: got %v, want context.Canceled", err)
	}
}

func TestEcdictUnavailable(t *testing.T) {
	ecdict.Init("")
	if (Ecdict{}).Available() {
		t.Fatal("Available() = true with no database configured")
	}
}
