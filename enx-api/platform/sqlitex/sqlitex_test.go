package sqlitex

import (
	"bytes"
	"context"
	zapLog "enx-api/platform/logger"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func openTestDB(t *testing.T, dbPath, level string) *gorm.DB {
	t.Helper()
	db, err := Open(dbPath, level)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	return db
}

func TestDSNForPathRetainsImmediateTxLock(t *testing.T) {
	dsn := dsnForPath("/tmp/enx.db")
	for _, want := range []string{
		"_pragma=journal_mode(WAL)",
		"_pragma=synchronous(NORMAL)",
		"_pragma=busy_timeout(10000)",
		"_txlock=immediate",
	} {
		if !strings.Contains(dsn, want) {
			t.Errorf("dsn %q missing %q", dsn, want)
		}
	}
}

func TestOpenCreatesParentDirLogsAndAppliesPragmas(t *testing.T) {
	var logs bytes.Buffer
	restore := zapLog.Swap(zapLog.NewConsole(&logs))
	t.Cleanup(restore)

	dbPath := filepath.Join(t.TempDir(), "nested", "dir", "open.db")
	db := openTestDB(t, dbPath, "info")

	if _, err := os.Stat(filepath.Dir(dbPath)); err != nil {
		t.Fatalf("parent directory not created: %v", err)
	}
	if !strings.Contains(logs.String(), "opening db:") {
		t.Errorf("logs missing %q: %s", "opening db:", logs.String())
	}

	var mode string
	if err := db.Raw("PRAGMA journal_mode").Scan(&mode).Error; err != nil || mode != "wal" {
		t.Errorf("journal_mode = %q (err=%v), want wal", mode, err)
	}
	var timeout, sync int
	if err := db.Raw("PRAGMA busy_timeout").Scan(&timeout).Error; err != nil || timeout != 10000 {
		t.Errorf("busy_timeout = %d (err=%v), want 10000", timeout, err)
	}
	if err := db.Raw("PRAGMA synchronous").Scan(&sync).Error; err != nil || sync != 1 {
		t.Errorf("synchronous = %d (err=%v), want 1", sync, err)
	}
}

func TestWithoutLoggedValuesHidesBoundParams(t *testing.T) {
	db := openTestDB(t, filepath.Join(t.TempDir(), "filter.db"), "error")

	filtered := WithoutLoggedValues(db)
	type paramFilter interface {
		ParamsFilter(context.Context, string, ...interface{}) (string, []interface{})
	}
	for _, candidate := range []logger.Interface{
		filtered.Logger,
		filtered.Logger.LogMode(logger.Info),
	} {
		pf, ok := candidate.(paramFilter)
		if !ok {
			t.Fatalf("logger %T does not implement ParamsFilter", candidate)
		}
		sql, params := pf.ParamsFilter(context.Background(), "UPDATE users SET email = ?", "secret@example.com")
		if sql != "UPDATE users SET email = ?" || params != nil {
			t.Errorf("ParamsFilter = (%q, %v), want original SQL and nil params", sql, params)
		}
	}
}

func TestSQLLogLevel(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want logger.LogLevel
	}{
		{"debug", logger.Info},
		{" DEBUG ", logger.Info},
		{"info", logger.Warn},
		{"", logger.Warn},
	} {
		if got := SQLLogLevel(tc.in); got != tc.want {
			t.Errorf("SQLLogLevel(%q) = %v, want %v", tc.in, got, tc.want)
		}
	}
}

func TestOpenErrorReturnsTypedDirErrorAndGormHandle(t *testing.T) {
	t.Run("mkdir failure returns CreateDirError and nil db", func(t *testing.T) {
		filePath := filepath.Join(t.TempDir(), "blocker")
		if err := os.WriteFile(filePath, nil, 0644); err != nil {
			t.Fatal(err)
		}

		db, err := Open(filepath.Join(filePath, "enx.db"), "error")
		if db != nil {
			t.Fatalf("Open db = %p, want nil on mkdir failure", db)
		}
		var dirErr *CreateDirError
		if !errors.As(err, &dirErr) {
			t.Fatalf("Open err = %v, want *CreateDirError", err)
		}
		if dirErr.Dir != filePath {
			t.Errorf("CreateDirError.Dir = %q, want %q", dirErr.Dir, filePath)
		}
	})

	t.Run("gorm open failure returns non-nil db handle", func(t *testing.T) {
		db, err := Open(t.TempDir(), "error")
		if err == nil {
			t.Fatal("Open on directory path succeeded, want error")
		}
		if db != nil {
			if sqlDB, dbErr := db.DB(); dbErr == nil {
				_ = sqlDB.Close()
			}
		}
		var dirErr *CreateDirError
		if errors.As(err, &dirErr) {
			t.Fatalf("Open err = %v, should not be *CreateDirError", err)
		}
		if db == nil {
			t.Fatal("Open returned nil *gorm.DB on gorm.Open error, want non-nil handle")
		}
	})
}
