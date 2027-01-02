package adapters

import (
	"context"
	"sync"
	"testing"

	"enx-api/dictionary"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func setupCandidatesDB(t *testing.T) *gorm.DB {
	t.Helper()
	db := sqlitextest.Open(t)
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	pool.SetMaxOpenConns(1)
	return db
}

func newCandidate(english string) dictionary.Candidate {
	return dictionary.Candidate{
		English: english, Chinese: "n. 候选", Quality: 5, PromptVersion: "v1",
		Status: dictionary.CandidatePending, HitCount: 1,
	}
}

func candidateRow(t *testing.T, db *gorm.DB, english string) sqlitex.AICandidate {
	t.Helper()
	var row sqlitex.AICandidate
	if err := db.Where("english = ?", english).First(&row).Error; err != nil {
		t.Fatalf("candidate %q: %v", english, err)
	}
	return row
}

func candidateCount(t *testing.T, db *gorm.DB) int64 {
	t.Helper()
	var n int64
	if err := db.Model(&sqlitex.AICandidate{}).Count(&n).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

func TestAICandidatesAreOneRowPerWordWhateverTheCaseOrApostrophe(t *testing.T) {
	db := setupCandidatesDB(t)
	ctx := context.Background()
	store := NewAICandidates(db)
	if affected, err := store.AddCandidate(ctx, newCandidate("Don’t")); err != nil || !affected {
		t.Fatalf("AddCandidate affected = %v, err = %v, want true and no error", affected, err)
	}
	if affected, err := store.AddCandidate(ctx, newCandidate("DON'T")); err != nil || !affected {
		t.Fatalf("AddCandidate affected = %v, err = %v, want true and no error", affected, err)
	}
	if n := candidateCount(t, db); n != 1 {
		t.Fatalf("rows = %d, want 1", n)
	}
	c, ok, err := store.FindCandidate(ctx, "don’t")
	if err != nil || !ok {
		t.Fatalf("find = %v %v", ok, err)
	}
	if c.HitCount != 2 || c.Status != dictionary.CandidatePending || c.English != "Don't" {
		t.Fatalf("candidate = %+v", c)
	}
}

func TestAICandidateInsertConflictKeepsStatusAndDefinition(t *testing.T) {
	db := setupCandidatesDB(t)
	ctx := context.Background()
	store := NewAICandidates(db)
	if affected, err := store.AddCandidate(ctx, newCandidate("rizzler")); err != nil || !affected {
		t.Fatalf("AddCandidate affected = %v, err = %v, want true and no error", affected, err)
	}
	update := db.Model(&sqlitex.AICandidate{}).Where("english = ?", "rizzler").
		Update("status", string(dictionary.CandidateRejected))
	if update.Error != nil || update.RowsAffected != 1 {
		t.Fatalf("reject candidate: affected %d rows, err = %v", update.RowsAffected, update.Error)
	}

	second := newCandidate("rizzler")
	second.Chinese = "n. 另一个"
	if affected, err := store.AddCandidate(ctx, second); err != nil || !affected {
		t.Fatalf("AddCandidate affected = %v, err = %v, want true and no error", affected, err)
	}
	row := candidateRow(t, db, "rizzler")
	if row.Status != "rejected" || row.Chinese != "n. 候选" || row.HitCount != 2 {
		t.Fatalf("row = %+v, want rejected, first definition, 2 hits", row)
	}
}

func TestAICandidateInsertIsSkippedWhenWordsHasALiveRow(t *testing.T) {
	db := setupCandidatesDB(t)
	seedWord(t, db, "rizzler", "n. 已有")

	if affected, err := NewAICandidates(db).AddCandidate(context.Background(), newCandidate("rizzler")); err != nil || affected {
		t.Fatalf("AddCandidate affected = %v, err = %v, want false and no error", affected, err)
	}
	if n := candidateCount(t, db); n != 0 {
		t.Fatalf("rows = %d, want none", n)
	}
}

func TestAICandidateHitCountIncrementsAtomically(t *testing.T) {
	db := setupCandidatesDB(t)
	ctx := context.Background()
	store := NewAICandidates(db)
	if affected, err := store.AddCandidate(ctx, newCandidate("rizzler")); err != nil || !affected {
		t.Fatalf("AddCandidate affected = %v, err = %v, want true and no error", affected, err)
	}
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := store.HitCandidate(ctx, "Rizzler"); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if got := candidateRow(t, db, "rizzler").HitCount; got != 21 {
		t.Fatalf("hit count = %d, want 21", got)
	}
}

func TestGuardedWordWriteSkipsARejectedCandidate(t *testing.T) {
	db := setupCandidatesDB(t)
	ctx := context.Background()
	c := newCandidate("rizzler")
	c.Status = dictionary.CandidateRejected
	if err := db.Create(&sqlitex.AICandidate{
		English: c.English, Chinese: c.Chinese, Quality: 5, Status: "rejected", HitCount: 1,
	}).Error; err != nil {
		t.Fatal(err)
	}

	id, stored, err := NewAICandidates(db).AddAIWord(ctx, dictionary.Entry{
		English: "rizzler", Chinese: "n. 高质量", Origin: dictionary.OriginAI, Quality: 9, PromptVersion: "v1",
	})
	if err != nil || stored || id != "" {
		t.Fatalf("got %q %v %v, want nothing stored", id, stored, err)
	}
	var n int64
	if err := db.Model(&sqlitex.Word{}).Count(&n).Error; err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("words rows = %d, want 0", n)
	}
	if candidateRow(t, db, "rizzler").Status != "rejected" {
		t.Fatal("the candidate must stay rejected")
	}
}

func TestGuardedWordWriteWithAPendingCandidateInsertsAndDeletesIt(t *testing.T) {
	db := setupCandidatesDB(t)
	ctx := context.Background()
	if affected, err := NewAICandidates(db).AddCandidate(ctx, newCandidate("rizzler")); err != nil || !affected {
		t.Fatalf("AddCandidate affected = %v, err = %v, want true and no error", affected, err)
	}

	id, stored, err := NewAICandidates(db).AddAIWord(ctx, dictionary.Entry{
		English: "rizzler", Chinese: "n. 高质量", Origin: dictionary.OriginAI, Quality: 9, PromptVersion: "v1",
	})
	if err != nil || !stored || id == "" {
		t.Fatalf("got %q %v %v", id, stored, err)
	}
	var w sqlitex.Word
	if err := db.Where("id = ?", id).First(&w).Error; err != nil {
		t.Fatal(err)
	}
	if w.Source != "ai" || w.AIQuality == nil || *w.AIQuality != 9 || w.AdminEditedAt != nil {
		t.Fatalf("word = %+v", w)
	}
	if n := candidateCount(t, db); n != 0 {
		t.Fatalf("candidates = %d, want the pending one deleted", n)
	}
}

func TestGuardedWordWriteWithNoCandidateInsertsLikeToday(t *testing.T) {
	db := setupCandidatesDB(t)
	id, stored, err := NewAICandidates(db).AddAIWord(context.Background(), dictionary.Entry{
		English: "rizzler", Chinese: "n. 高质量", Origin: dictionary.OriginAI, Quality: 9, PromptVersion: "v1",
	})
	if err != nil || !stored || id == "" {
		t.Fatalf("got %q %v %v", id, stored, err)
	}
}

func TestGuardedWordWriteWithALiveRowReturnsItsIDAndLeavesItUnchanged(t *testing.T) {
	db := setupCandidatesDB(t)
	winner := seedWord(t, db, "rizzler", "n. 先到的")

	id, stored, err := NewAICandidates(db).AddAIWord(context.Background(), dictionary.Entry{
		English: "Rizzler", Chinese: "n. 后到的", Origin: dictionary.OriginAI, Quality: 9, PromptVersion: "v1",
	})
	if err != nil || !stored || id != winner {
		t.Fatalf("got %q %v %v, want the winner %q", id, stored, err, winner)
	}
	var w sqlitex.Word
	if err := db.Where("id = ?", winner).First(&w).Error; err != nil {
		t.Fatal(err)
	}
	if w.Chinese == nil || *w.Chinese != "n. 先到的" {
		t.Fatalf("existing row changed: %+v", w)
	}
}
