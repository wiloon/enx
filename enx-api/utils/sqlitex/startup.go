package sqlitex

import (
	platformsqlitex "enx-api/platform/sqlitex"
	"enx-api/schema"
	"errors"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

var DB *gorm.DB

// Init opens the database at dbPath with full SQL logging, as tests and
// tools expect. It panics when initialisation fails, so no caller carries on
// with a broken database. It returns the handle, which is also stored in DB.
func Init(dbPath string) *gorm.DB {
	db, err := InitWithLogLevel(dbPath, "debug")
	if err != nil {
		panic(err)
	}
	return db
}

// InitWithLogLevel opens the database at dbPath (config db.path), deriving
// the SQL log level from the application log level (see SQLLogLevel), and
// migrates it. It returns the handle, which is also stored in DB. An error
// comes with a nil handle and means the database must not be used: main exits.
func InitWithLogLevel(dbPath, level string) (*gorm.DB, error) {
	if err := schema.CheckBillingSchema(dbPath); err != nil {
		return nil, err
	}
	db, err := openDatabase(dbPath, level)
	if err != nil {
		return nil, err
	}
	if err := schema.Migrate(db); err != nil {
		return nil, err
	}
	return db, nil
}

func openDatabase(dbPath, level string) (*gorm.DB, error) {
	db, err := platformsqlitex.Open(dbPath, level)
	// A directory creation failure leaves the prior handle in place.
	// Once GORM attempts to open the file, DB reflects the returned handle.
	var dirErr *platformsqlitex.CreateDirError
	if !errors.As(err, &dirErr) {
		DB = db
	}
	return db, err
}

// WithoutLoggedValues returns db whose SQL log shows its statements with `?`
// in place of every bound value, for writes of personal data such as a
// user's email, name or avatar URL.
func WithoutLoggedValues(db *gorm.DB) *gorm.DB {
	return platformsqlitex.WithoutLoggedValues(db)
}

// SQLLogLevel maps the application log level to GORM's. Every statement is
// traced only at debug; otherwise GORM reports slow queries and errors.
func SQLLogLevel(level string) logger.LogLevel {
	return platformsqlitex.SQLLogLevel(level)
}
