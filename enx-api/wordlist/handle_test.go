package wordlist

import (
	"context"
	"testing"

	"gorm.io/gorm"

	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
)

// The legacy global is the second database, so a WordList built on the first
// that reads the global shows up. Must not run in parallel.
func TestWordListRemovesFromItsOwnDatabase(t *testing.T) {
	first := sqlitextest.Open(t)
	second := sqlitextest.Open(t)
	for _, db := range []*gorm.DB{first, second} {
		if err := db.Create(&sqlitex.Word{Id: "w1", English: "alpha"}).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&sqlitex.UserDict{UserId: "u1", WordId: "w1", QueryCount: 1}).Error; err != nil {
			t.Fatal(err)
		}
	}

	if err := NewWordList(first).Remove(context.Background(), "u1", "alpha"); err != nil {
		t.Fatalf("Remove: %v", err)
	}

	var inFirst, inSecond int64
	if err := first.Model(&sqlitex.UserDict{}).Count(&inFirst).Error; err != nil {
		t.Fatal(err)
	}
	if err := second.Model(&sqlitex.UserDict{}).Count(&inSecond).Error; err != nil {
		t.Fatal(err)
	}
	if inFirst != 0 || inSecond != 1 {
		t.Fatalf("user_dicts rows: first %d, second %d, want 0 and 1", inFirst, inSecond)
	}
}
