// Package sqlitextest gives tests a database handle.
package sqlitextest

import (
	"path/filepath"
	"testing"
	"time"

	"enx-api/utils/sqlitex"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

// SeedBetaAccounts creates two accounts that each hold beta credits: liveUser's
// pool expires an hour from now, expiredUser's a second ago. Both carry the
// given top-up balance. It returns the two expiries in Unix seconds.
func SeedBetaAccounts(t testing.TB, db *gorm.DB, liveUser, expiredUser string, topup, beta int64) (live, past int64) {
	t.Helper()
	live, past = time.Now().Add(time.Hour).Unix(), time.Now().Add(-time.Second).Unix()
	for _, a := range []sqlitex.CreditAccount{
		{UserId: liveUser, TopupBalance: topup, BetaBalance: beta, BetaExpiresAt: &live, UpdatedAt: 1},
		{UserId: expiredUser, TopupBalance: topup, BetaBalance: beta, BetaExpiresAt: &past, UpdatedAt: 1},
	} {
		if err := db.Create(&a).Error; err != nil {
			t.Fatalf("seed beta account %s: %v", a.UserId, err)
		}
	}
	return live, past
}

// Open opens a migrated database in a new t.TempDir() and returns its handle.
// Code not yet converted to take a handle reads sqlitex.DB, so Open sets that
// to the same handle. When the test ends the database is closed and the
// previous sqlitex.DB restored, so tests using it must not run in parallel.
func Open(t testing.TB) *gorm.DB {
	t.Helper()
	// TempDir registers its removal now, so it runs after the close below.
	path := filepath.Join(t.TempDir(), "enx.db")
	previous := sqlitex.DB
	t.Cleanup(func() { sqlitex.DB = previous })
	db, err := sqlitex.InitWithLogLevel(path, "warn")
	if err != nil {
		t.Fatalf("open test database: %v", err)
	}
	closeOnCleanup(t, db)
	return db
}

// OpenMemory opens a silent in-memory database migrated only for models and
// closes it when the test ends. It leaves sqlitex.DB untouched.
func OpenMemory(t testing.TB, models ...any) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{
		Logger: gormlogger.Default.LogMode(gormlogger.Silent),
	})
	if err != nil {
		t.Fatalf("open in-memory database: %v", err)
	}
	closeOnCleanup(t, db)
	if err := db.AutoMigrate(models...); err != nil {
		t.Fatalf("migrate in-memory database: %v", err)
	}
	return db
}

// closeOnCleanup closes db's connection when the test ends.
func closeOnCleanup(t testing.TB, db *gorm.DB) {
	t.Helper()
	t.Cleanup(func() {
		sqlDB, err := db.DB()
		if err == nil {
			err = sqlDB.Close()
		}
		if err != nil {
			t.Errorf("close test database: %v", err)
		}
	})
}
