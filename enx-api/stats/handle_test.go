package stats

import (
	"context"
	"testing"

	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
)

// The legacy global is the second database, so a ReadingStats built on the
// first that reads the global shows up. Must not run in parallel.
func TestReadingStatsWritesToItsOwnDatabase(t *testing.T) {
	first := sqlitextest.Open(t)
	second := sqlitextest.Open(t)

	applied, err := NewReadingStats(first).Ingest(context.Background(), "u1",
		report("own-db", "2026-09-16", Delta{WordsRead: 10}), now, limits.MaxWordsPerReport)
	if err != nil || !applied {
		t.Fatalf("Ingest = %v, %v", applied, err)
	}

	for _, model := range []any{&sqlitex.DailyStat{}, &sqlitex.StatsIngestLog{}} {
		var inFirst, inSecond int64
		if err := first.Model(model).Count(&inFirst).Error; err != nil {
			t.Fatal(err)
		}
		if err := second.Model(model).Count(&inSecond).Error; err != nil {
			t.Fatal(err)
		}
		if inFirst != 1 || inSecond != 0 {
			t.Fatalf("%T rows: first %d, second %d, want 1 and 0", model, inFirst, inSecond)
		}
	}
}
