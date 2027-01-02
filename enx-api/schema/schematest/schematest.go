// Package schematest gives tests a database handle.
package schematest

import (
	"context"
	"database/sql"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/schema"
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
	for _, a := range []schema.CreditAccount{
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

// beginSpy counts the transactions db starts; on this database the writer lock
// is held once BeginTx returns.
type beginSpy struct {
	*sql.DB
	begins atomic.Int64
}

func (s *beginSpy) BeginTx(ctx context.Context, opts *sql.TxOptions) (*sql.Tx, error) {
	tx, err := s.DB.BeginTx(ctx, opts)
	if err == nil {
		s.begins.Add(1)
	}
	return tx, err
}

func (s *beginSpy) GetDBConn() (*sql.DB, error) { return s.DB, nil }

// ClockCrossingAtBegin returns a clock that reads before until arm is called
// and a transaction has started on db since, and after from then on. It models
// a request that queued for the writer lock across a cutoff: only a clock read
// once the transaction holds the lock sees after. Transactions before arm
// (seeding) do not count. It replaces db's connection pool, so call it before
// the handle is handed to code that keeps its own copy of the pool.
func ClockCrossingAtBegin(db *gorm.DB, before, after time.Time) (clock func() time.Time, arm func()) {
	sqlDB, err := db.DB()
	if err != nil {
		panic(err)
	}
	spy := &beginSpy{DB: sqlDB}
	db.ConnPool = spy
	db.Statement.ConnPool = spy
	var base atomic.Int64
	var armed atomic.Bool
	clock = func() time.Time {
		if armed.Load() && spy.begins.Load() > base.Load() {
			return after
		}
		return before
	}
	arm = func() {
		base.Store(spy.begins.Load())
		armed.Store(true)
	}
	return clock, arm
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
