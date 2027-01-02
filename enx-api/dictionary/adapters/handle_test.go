//go:build integration

package adapters

import (
	"context"
	"reflect"
	"testing"
	"time"

	"enx-api/dictionary"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

// twoDatabases returns two databases. The legacy global is the second, so an
// adapter built on the first that reads the global shows up. The tests using it
// must not run in parallel.
func twoDatabases(t *testing.T) (first, second *gorm.DB) {
	t.Helper()
	first = sqlitextest.Open(t)
	second = sqlitextest.Open(t)
	return first, second
}

func assertRowOnlyIn(t *testing.T, first, second *gorm.DB, model any) {
	t.Helper()
	var inFirst, inSecond int64
	if err := first.Model(model).Count(&inFirst).Error; err != nil {
		t.Fatal(err)
	}
	if err := second.Model(model).Count(&inSecond).Error; err != nil {
		t.Fatal(err)
	}
	if inFirst != 1 || inSecond != 0 {
		t.Fatalf("rows: first %d, second %d, want 1 and 0", inFirst, inSecond)
	}
}

func TestAICandidatesWritesToItsOwnDatabase(t *testing.T) {
	first, second := twoDatabases(t)

	affected, err := NewAICandidates(first).AddCandidate(context.Background(), newCandidate("rizzler"))
	if err != nil || !affected {
		t.Fatalf("AddCandidate = %v, %v", affected, err)
	}
	assertRowOnlyIn(t, first, second, &sqlitex.AICandidate{})
}

func TestAIEnglishDefinitionsWritesToItsOwnDatabase(t *testing.T) {
	first, second := twoDatabases(t)

	inserted, err := NewAIEnglishDefinitions(first).Insert(context.Background(), dictionary.EnglishAIRow{
		WordID: "w1", Senses: []dictionary.Sense{{POS: "n.", Gloss: "a charmer"}},
	})
	if err != nil || !inserted {
		t.Fatalf("Insert = %v, %v", inserted, err)
	}
	assertRowOnlyIn(t, first, second, &sqlitex.AIEnglishDefinition{})
}

func TestQuotaUsageWritesToItsOwnDatabase(t *testing.T) {
	first, second := twoDatabases(t)

	allowed, err := NewQuotaUsage(first).Charge(context.Background(), "u1", quotaNoon, 1, 5)
	if err != nil || !allowed {
		t.Fatalf("Charge = %v, %v", allowed, err)
	}
	assertRowOnlyIn(t, first, second, &sqlitex.DictionaryQuotaUsage{})
}

func TestAnonymousDeviceUsageWritesToItsOwnDatabase(t *testing.T) {
	first, second := twoDatabases(t)

	allowed, err := NewAnonymousDeviceUsage(first).Take(context.Background(), "h1", quotaNoon, 5)
	if err != nil || !allowed {
		t.Fatalf("Take = %v, %v", allowed, err)
	}
	assertRowOnlyIn(t, first, second, &sqlitex.AnonymousDeviceUsage{})
}

func TestWordsTableReadsItsOwnDatabase(t *testing.T) {
	first, _ := twoDatabases(t)
	if err := first.Create(&sqlitex.Word{Id: "w1", English: "alpha"}).Error; err != nil {
		t.Fatal(err)
	}

	id, ok, err := NewWords(first).ID(context.Background(), "alpha")
	if err != nil || !ok || id != "w1" {
		t.Fatalf("ID = %q, %v, %v, want w1", id, ok, err)
	}
}

func TestLookedUpWordsReadsItsOwnDatabase(t *testing.T) {
	first, _ := twoDatabases(t)
	now := time.Now().UnixMilli()
	if err := first.Create(&sqlitex.Word{Id: "w1", English: "alpha", CreatedAt: now, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	if err := first.Create(&sqlitex.UserDict{UserId: "u1", WordId: "w1", QueryCount: 1}).Error; err != nil {
		t.Fatal(err)
	}

	got, err := NewLookedUpWords(first).LookedUpWords(context.Background(), "u1", []string{"alpha"})
	if err != nil || !reflect.DeepEqual(got, []string{"alpha"}) {
		t.Fatalf("LookedUpWords = %v, %v, want [alpha]", got, err)
	}
}
