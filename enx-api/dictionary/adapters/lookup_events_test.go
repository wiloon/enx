package adapters

import (
	"context"
	"testing"
	"time"

	"enx-api/dictionary"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func setupLookupEventsDB(t *testing.T) *gorm.DB {
	t.Helper()
	return sqlitextest.Open(t)
}

func TestLookupEventsAddStoresTheEvent(t *testing.T) {
	db := setupLookupEventsDB(t)
	at := time.Date(2026, 10, 15, 12, 0, 0, 123_000_000, time.UTC)

	err := LookupEvents{}.Add(context.Background(), dictionary.LookupEvent{
		UserID: "u1", At: at, TZOffsetMinutes: 480, Outcome: dictionary.OutcomeAllowed,
	})
	if err != nil {
		t.Fatal(err)
	}

	var rows []sqlitex.LookupEvent
	db.Find(&rows)
	want := sqlitex.LookupEvent{UserID: "u1", At: at.UnixMilli(), TZOffsetMinutes: 480, Outcome: "allowed"}
	if len(rows) != 1 || rows[0] != want {
		t.Fatalf("rows %+v, want [%+v]", rows, want)
	}
}
