package main

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"enx-api/repo"
	"enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/userstats"
	"enx-api/utils/sqlitex"
)

// Active users are rolled up before the expired events are deleted: the
// first day inside retention counts, in its MAU, a user whose only lookup is
// about to expire (ADR-059 Decision 4).
func TestLookupEventJobRollsUpActiveUsersBeforeDeleting(t *testing.T) {
	db := sqlitex.Init(filepath.Join(t.TempDir(), "job.db"))
	now := time.Date(2026, 10, 16, 1, 30, 0, 0, time.UTC)
	const retention = 31 // cutoff 2026-09-15 01:30; first full day 2026-09-16
	ctx := context.Background()
	for _, e := range []schema.LookupEvent{
		{UserID: "expiring", At: time.Date(2026, 9, 15, 0, 30, 0, 0, time.UTC).UnixMilli(), Outcome: "allowed"},
		{UserID: "kept", At: time.Date(2026, 9, 16, 9, 0, 0, 0, time.UTC).UnixMilli(), Outcome: "allowed"},
	} {
		if err := repo.AddLookupEvent(ctx, e); err != nil {
			t.Fatal(err)
		}
	}

	svc := userstats.NewService(userstats.UserStats{}, func() time.Time { return now })
	runLookupEventJob(ctx, db, now, retention, svc)

	days, err := userstats.UserStats{}.ActiveDays(ctx, "2026-09-16", "2026-09-16")
	if err != nil {
		t.Fatal(err)
	}
	if len(days) != 1 || days[0].MAU != 2 {
		t.Fatalf("2026-09-16 = %+v, want MAU 2 (the expiring user still counted)", days)
	}
	if _, ok, _ := (userstats.UserStats{}).FirstEvent(ctx); !ok {
		t.Fatal("every event was deleted")
	}
	if first, _, _ := (userstats.UserStats{}).FirstEvent(ctx); first.Before(now.AddDate(0, 0, -retention)) {
		t.Errorf("an event past retention is still there: %v", first)
	}
}

// ADR-079 Decision 5: the daily quota counter is kept as long as lookup
// events, by the same hourly job.
func TestStatsJobDeletesQuotaUsageOutsideTheLookupEventRetention(t *testing.T) {
	db := sqlitex.Init(filepath.Join(t.TempDir(), "job.db"))
	now := time.Date(2026, 10, 16, 1, 30, 0, 0, time.UTC)
	const retention = 31 // the window starts 2026-09-15 01:30
	for _, day := range []string{"2026-09-14", "2026-09-15", "2026-10-16"} {
		if err := db.Create(&schema.DictionaryQuotaUsage{UserID: "u1", UTCDay: day, Used: 1}).Error; err != nil {
			t.Fatal(err)
		}
	}

	runStatsJobs(context.Background(), db, now, time.Hour, retention, userstats.NewService(userstats.UserStats{}, func() time.Time { return now }))

	var days []string
	db.Model(&schema.DictionaryQuotaUsage{}).Order("utc_day").Pluck("utc_day", &days)
	if len(days) != 2 || days[0] != "2026-09-15" || days[1] != "2026-10-16" {
		t.Fatalf("days left %v, want [2026-09-15 2026-10-16]", days)
	}
}

// ADR-028 Decision 5: the hourly job deletes the ingest-log rows older than
// the TTL and keeps the fresh ones.
func TestStatsJobPurgesExpiredIngestLogRows(t *testing.T) {
	db := sqlitextest.Open(t)
	now := time.Date(2026, 10, 16, 1, 30, 0, 0, time.UTC)
	const ttl = 24 * time.Hour
	for _, r := range []schema.StatsIngestLog{
		{ClientEventID: "expired", UserID: "u1", CreatedAt: now.Add(-ttl - time.Minute).UnixMilli()},
		{ClientEventID: "fresh", UserID: "u1", CreatedAt: now.Add(-ttl + time.Minute).UnixMilli()},
	} {
		if err := db.Create(&r).Error; err != nil {
			t.Fatal(err)
		}
	}

	runStatsJobs(context.Background(), db, now, ttl, 31, userstats.NewService(userstats.UserStats{}, func() time.Time { return now }))

	var left []string
	if err := db.Model(&schema.StatsIngestLog{}).Order("client_event_id").Pluck("client_event_id", &left).Error; err != nil {
		t.Fatal(err)
	}
	if len(left) != 1 || left[0] != "fresh" {
		t.Fatalf("ingest-log rows left %v, want [fresh]", left)
	}
}

// ADR-095: the anonymous device rows of finished UTC days are rolled up and
// deleted by the stats job, even when the active-users rollup (which makes
// the lookup event job return early) fails.
func TestStatsJobRollsUpAnonymousDeviceUsage(t *testing.T) {
	db := sqlitex.Init(filepath.Join(t.TempDir(), "job.db"))
	now := time.Date(2026, 10, 16, 1, 30, 0, 0, time.UTC)
	for _, r := range []schema.AnonymousDeviceUsage{
		{DeviceHash: "h1", UTCDay: "2026-10-15", Used: 2},
		{DeviceHash: "h2", UTCDay: "2026-10-15", Used: 5},
		{DeviceHash: "h1", UTCDay: "2026-10-16", Used: 1},
	} {
		if err := db.Create(&r).Error; err != nil {
			t.Fatal(err)
		}
	}
	// The active-users rollup fails, so runLookupEventJob returns early.
	if err := db.Migrator().DropTable(&schema.LookupEvent{}); err != nil {
		t.Fatal(err)
	}

	runStatsJobs(context.Background(), db, now, time.Hour, 31, userstats.NewService(userstats.UserStats{}, func() time.Time { return now }))

	var got []schema.AnonymousLookupsDay
	db.Find(&got)
	if len(got) != 1 || got[0] != (schema.AnonymousLookupsDay{UTCDay: "2026-10-15", Devices: 2, Lookups: 7}) {
		t.Fatalf("aggregate rows %+v, want 2026-10-15: 2 devices, 7 lookups", got)
	}
	var days []string
	db.Model(&schema.AnonymousDeviceUsage{}).Pluck("utc_day", &days)
	if len(days) != 1 || days[0] != "2026-10-16" {
		t.Fatalf("device rows left for %v, want only today's", days)
	}
}
