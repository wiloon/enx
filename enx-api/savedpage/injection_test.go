package savedpage_test

import (
	"context"
	"testing"
	"time"

	"enx-api/savedpage"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func TestSavedPagesWriteToTheInjectedDatabase(t *testing.T) {
	injected := sqlitextest.Open(t)
	other := sqlitextest.Open(t) // the legacy global now points here

	page, created, err := savedpage.NewSavedPages(injected).Save(context.Background(), "owner",
		savedpage.Input{URL: "https://example.com/a", Title: "a"}, time.Now())
	if err != nil || !created {
		t.Fatalf("Save: created=%v err=%v", created, err)
	}

	count := func(db *gorm.DB) (n int64) {
		t.Helper()
		if err := db.Model(&sqlitex.SavedPage{}).Where("id = ?", page.ID).Count(&n).Error; err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := count(injected); n != 1 {
		t.Errorf("injected database has %d rows, want 1", n)
	}
	if n := count(other); n != 0 {
		t.Errorf("other database has %d rows, want 0", n)
	}
}
