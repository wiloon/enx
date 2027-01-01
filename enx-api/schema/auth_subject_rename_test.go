package schema

import (
	"enx-api/schema/testdata/sqlitefixture"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"gorm.io/gorm"
)

func TestMigrate_FailedRenameRollsBackAndStopsBeforeAutoMigrate(t *testing.T) {
	for _, failAt := range []string{stepAuthSubjectColumnRenamed, stepAuthSubjectIndexReplaced} {
		t.Run(failAt, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "enx.db")
			db := sqlitefixture.Open(t, path, "")
			sqlitefixture.Exec(t, db,
				`CREATE TABLE users (id TEXT PRIMARY KEY, clerk_user_id TEXT, email TEXT, name TEXT, status TEXT)`,
				`CREATE UNIQUE INDEX idx_users_clerk_user_id ON users(clerk_user_id)`,
				`INSERT INTO users (id, clerk_user_id, email, name, status) VALUES ('u1', 'sub_a', 'a@example.com', 'A', 'active')`,
				`INSERT INTO users (id, clerk_user_id, email, name, status) VALUES ('u2', NULL, 'b@example.com', 'B', 'active')`,
			)

			err := migrate(db, authSubjectRename{afterStep: func(step string, _ *gorm.DB) error {
				if step == failAt {
					return errors.New("disk full")
				}
				return nil
			}})
			if err == nil || !strings.Contains(err.Error(), "disk full") {
				t.Fatalf("Migrate = %v, want disk full", err)
			}
			sqlitefixture.Close(t, db)
			db = sqlitefixture.Open(t, path, "")
			if !db.Migrator().HasColumn("users", "clerk_user_id") {
				t.Fatal("failed rename dropped clerk_user_id")
			}
			if db.Migrator().HasColumn("users", "auth_subject") {
				t.Fatal("failed rename left auth_subject (or AutoMigrate ran)")
			}
			if !db.Migrator().HasIndex("users", "idx_users_clerk_user_id") {
				t.Fatal("idx_users_clerk_user_id lost after rollback")
			}
			if db.Migrator().HasIndex("users", "idx_users_auth_subject") {
				t.Fatal("idx_users_auth_subject present after rollback")
			}
			var got []string
			if err := db.Raw(`SELECT coalesce(clerk_user_id, '<null>') FROM users WHERE id IN ('u1','u2') ORDER BY id`).Scan(&got).Error; err != nil {
				t.Fatal(err)
			}
			if len(got) != 2 || got[0] != "sub_a" || got[1] != "<null>" {
				t.Fatalf("values after failed rename = %v", got)
			}
		})
	}
}
