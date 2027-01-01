//go:build integration

package adapters_test

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/account/adapters"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

func TestAdmissionWritersRejectAMissingKeyWithoutSQL(t *testing.T) {
	db := sqlitextest.Open(t)
	var statements atomic.Int32
	count := func(*gorm.DB) { statements.Add(1) }
	for _, kind := range []string{"gorm:query", "gorm:create", "gorm:update", "gorm:delete", "gorm:raw"} {
		name := "admission-count-" + kind
		hook := db.Callback().Query()
		switch kind {
		case "gorm:create":
			hook = db.Callback().Create()
		case "gorm:update":
			hook = db.Callback().Update()
		case "gorm:delete":
			hook = db.Callback().Delete()
		case "gorm:raw":
			hook = db.Callback().Raw()
		}
		if err := hook.Before(kind).Register(name, count); err != nil {
			t.Fatal(err)
		}
	}
	guards := adapters.NewGuards(db, account.NewEmailHMAC(""), time.Now)
	ctx := context.Background()
	for _, err := range []error{
		guards.RecordDeletedSubject(ctx, "https://logto.example/oidc", "user-1"),
		guards.DisableIdentity(ctx, "union-1"),
		guards.EnableIdentity(ctx, "union-1"),
		guards.BanIdentity(ctx, "union-1"),
	} {
		if !errors.Is(err, account.ErrAdmissionKey) {
			t.Fatalf("writer = %v, want a missing key", err)
		}
	}
	if err := guards.RecordDeletedSubject(ctx, "", ""); !errors.Is(err, account.ErrAdmissionKey) {
		t.Fatalf("empty identity with no key = %v", err)
	}
	if statements.Load() != 0 {
		t.Fatalf("keyless writers ran %d statements", statements.Load())
	}
	assertAdmissionRows(t, db, 0, 0, 0)
}

func TestAdmissionRecordsSurviveReopeningAndStaySeparate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "enx.db")
	previous := sqlitex.DB
	t.Cleanup(func() { sqlitex.DB = previous })
	db := openAdmissionDB(t, path)
	hash := account.NewEmailHMAC("test-hmac")
	guards := adapters.NewGuards(db, hash, func() time.Time { return time.Unix(1_700_000_000, 0) })
	ctx := context.Background()
	const issuer, subject, unionID = "https://logto.example/oidc", "user-1", "union-1"
	if err := guards.RecordDeletedSubject(ctx, "", subject); !errors.Is(err, account.ErrAdmissionIdentity) {
		t.Fatalf("empty issuer = %v", err)
	}
	if err := guards.DisableIdentity(ctx, "bad value"); !errors.Is(err, account.ErrAdmissionIdentity) {
		t.Fatalf("malformed union = %v", err)
	}
	assertAdmissionRows(t, db, 0, 0, 0)
	if err := guards.RecordDeletedSubject(ctx, issuer, subject); err != nil {
		t.Fatal(err)
	}
	if err := guards.RecordDeletedSubject(ctx, issuer, subject); err != nil {
		t.Fatal(err)
	}
	if err := guards.DisableIdentity(ctx, unionID); err != nil || guards.BanIdentity(ctx, unionID) != nil {
		t.Fatal("disable or ban")
	}
	if err := guards.DisableIdentity(ctx, unionID); err != nil || guards.BanIdentity(ctx, unionID) != nil {
		t.Fatal("repeat disable or ban")
	}
	assertAdmissionRows(t, db, 1, 1, 1)
	var digest, storedUnion string
	if err := db.Raw("SELECT digest FROM deleted_logto_subjects").Row().Scan(&digest); err != nil {
		t.Fatal(err)
	}
	if digest != hash.AdmissionDigest(account.LogtoSubjectNamespace, issuer, subject) || digest == issuer || digest == subject {
		t.Fatalf("stored subject digest = %s", digest)
	}
	if err := db.Raw("SELECT identity_hmac FROM wechat_identity_bans").Row().Scan(&storedUnion); err != nil || storedUnion != hash.OfWeChatUnionID(unionID) || storedUnion == unionID {
		t.Fatalf("stored ban = %s, %v", storedUnion, err)
	}
	var recorded int64
	if err := db.Raw("SELECT recorded_at FROM deleted_logto_subjects").Row().Scan(&recorded); err != nil || recorded != 1_700_000_000 {
		t.Fatalf("recorded_at = %d, %v", recorded, err)
	}
	reader := guards.Open(db)
	deleted, err := reader.SubjectDeleted(ctx, issuer, subject)
	if err != nil || !deleted {
		t.Fatalf("deleted = %v, %v", deleted, err)
	}
	other, err := reader.SubjectDeleted(ctx, "https://other.example/oidc", subject)
	if err != nil || other {
		t.Fatalf("other issuer deleted = %v, %v", other, err)
	}
	swapped, err := reader.SubjectDeleted(ctx, subject, issuer)
	if err != nil || swapped {
		t.Fatalf("swapped fields deleted = %v, %v", swapped, err)
	}
	identity := hash.OfWeChatUnionID(unionID)
	denied, err := reader.IdentityDenied(ctx, identity)
	if err != nil || !denied {
		t.Fatalf("denied = %v, %v", denied, err)
	}
	if err := guards.EnableIdentity(ctx, unionID); err != nil {
		t.Fatal(err)
	}
	if err := guards.EnableIdentity(ctx, "never-disabled"); err != nil {
		t.Fatalf("enable of a missing row = %v", err)
	}
	assertAdmissionRows(t, db, 1, 0, 1)
	denied, err = reader.IdentityDenied(ctx, identity)
	if err != nil || !denied {
		t.Fatalf("ban after enable = %v, %v", denied, err)
	}
	blank, err := reader.IdentityDenied(ctx, "")
	if err != nil || blank {
		t.Fatalf("empty identity = %v, %v", blank, err)
	}
	missing, err := reader.SubjectDeleted(ctx, "", subject)
	if err != nil || missing {
		t.Fatalf("empty issuer read = %v, %v", missing, err)
	}
	closeAdmissionDB(t, db)
	reopened := openAdmissionDB(t, path)
	again := adapters.NewGuards(reopened, hash, time.Now).Open(reopened)
	deleted, err = again.SubjectDeleted(ctx, issuer, subject)
	denied, deniedErr := again.IdentityDenied(ctx, identity)
	if err != nil || deniedErr != nil || !deleted || !denied {
		t.Fatalf("reopened deleted=%v (%v) denied=%v (%v)", deleted, err, denied, deniedErr)
	}
	assertAdmissionRows(t, reopened, 1, 0, 1)
}

func openAdmissionDB(t *testing.T, path string) *gorm.DB {
	t.Helper()
	db, err := sqlitex.InitWithLogLevel(path, "warn")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeAdmissionDB(t, db) })
	return db
}

func closeAdmissionDB(t *testing.T, db *gorm.DB) {
	t.Helper()
	sqlDB, err := db.DB()
	if err == nil {
		err = sqlDB.Close()
	}
	if err != nil && !errors.Is(err, sql.ErrConnDone) {
		t.Errorf("close admission database: %v", err)
	}
}

func assertAdmissionRows(t *testing.T, db *gorm.DB, deleted, disabled, banned int64) {
	t.Helper()
	for table, want := range map[string]int64{
		"deleted_logto_subjects": deleted, "wechat_identity_disables": disabled, "wechat_identity_bans": banned,
	} {
		var got int64
		if err := db.Table(table).Count(&got).Error; err != nil || got != want {
			t.Fatalf("%s = %d, err = %v, want %d", table, got, err, want)
		}
	}
}
