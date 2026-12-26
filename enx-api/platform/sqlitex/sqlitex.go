package sqlitex

import (
	"context"
	zapLog "enx-api/platform/logger"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const dsnParams = "?_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=busy_timeout(10000)&_txlock=immediate"

// CreateDirError reports a failure creating the database parent directory
// before opening SQLite.
type CreateDirError struct {
	Dir string
	Err error
}

func (e *CreateDirError) Error() string {
	return fmt.Sprintf("create database directory %s: %v", e.Dir, e.Err)
}

func (e *CreateDirError) Unwrap() error {
	return e.Err
}

// Open ensures dbPath's parent directory exists and opens a SQLite database
// with ENX's GORM logger and connection pragmas (WAL, NORMAL synchronous mode,
// 10s busy timeout, and immediate transactions).
//
// Directory creation failures return a nil handle and *CreateDirError. If
// gorm.Open itself fails, Open returns the *gorm.DB handle from gorm.Open
// alongside the wrapped error so legacy callers can preserve their global DB
// assignment semantics.
func Open(dbPath, level string) (*gorm.DB, error) {
	newLogger := logger.New(
		log.New(os.Stdout, "\r\n", log.LstdFlags), // io writer
		logger.Config{
			SlowThreshold:             time.Second, // Slow SQL threshold
			LogLevel:                  SQLLogLevel(level),
			IgnoreRecordNotFoundError: true, // Ignore ErrRecordNotFound error for logger
			Colorful:                  true, // Disable color
		},
	)

	// Ensure database directory exists
	dbDir := filepath.Dir(dbPath)
	if err := os.MkdirAll(dbDir, 0755); err != nil {
		return nil, &CreateDirError{Dir: dbDir, Err: err}
	}

	zapLog.Infof("opening db: %s", dbPath)
	// busy_timeout: without it, a writer that finds the file locked by
	// another writer gets SQLITE_BUSY immediately instead of waiting. The
	// credit ledger (billing/credit) relies on concurrent writers queuing
	// rather than failing outright -- see ADR-009 Decision 5's "SQLite
	// 特别说明".
	//
	// _txlock=immediate: a db.Transaction() that reads before it writes
	// (e.g. ledger.ensureAccount's FirstOrCreate before the balance UPDATE)
	// defaults to BEGIN DEFERRED, which takes its read snapshot at the
	// first statement and only grabs the write lock later, at the UPDATE.
	// In WAL mode, if another connection commits a write in between, that
	// upgrade fails with SQLITE_BUSY immediately -- busy_timeout only
	// retries a *blocked* lock wait, not a stale-snapshot upgrade, so it
	// doesn't help here. BEGIN IMMEDIATE grabs the write lock at the start
	// of the transaction instead, turning that failure mode into a normal
	// lock wait that busy_timeout does cover. Verified empirically: without
	// this, ~94% of 300 concurrent ledger writers to the same row failed
	// with SQLITE_BUSY instantly; with it, all queue and succeed.
	db, err := gorm.Open(sqlite.Open(dsnForPath(dbPath)), &gorm.Config{
		Logger: newLogger,
	})
	if err != nil {
		return db, fmt.Errorf("open database %s: %w", dbPath, err)
	}
	return db, nil
}

func dsnForPath(dbPath string) string {
	return dbPath + dsnParams
}

// WithoutLoggedValues returns db whose SQL log shows its statements with `?`
// in place of every bound value, for writes of personal data such as a
// user's email, name or avatar URL.
func WithoutLoggedValues(db *gorm.DB) *gorm.DB {
	return db.Session(&gorm.Session{Logger: valuesHidden{db.Logger}})
}

type valuesHidden struct{ logger.Interface }

func (l valuesHidden) LogMode(level logger.LogLevel) logger.Interface {
	return valuesHidden{l.Interface.LogMode(level)}
}

func (valuesHidden) ParamsFilter(_ context.Context, sql string, _ ...interface{}) (string, []interface{}) {
	return sql, nil
}

// SQLLogLevel maps the application log level to GORM's. Every statement is
// traced only at debug; otherwise GORM reports slow queries and errors.
func SQLLogLevel(level string) logger.LogLevel {
	if strings.EqualFold(strings.TrimSpace(level), "debug") {
		return logger.Info
	}
	return logger.Warn
}
