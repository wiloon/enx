//go:build integration

package repo

import (
	"path/filepath"
	"testing"
	"time"

	"enx-api/account/adapters"
	platformsqlitex "enx-api/platform/sqlitex"
	"enx-api/schema"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

func TestTrialGrantStorageSurvivesUpgradeAndLegacyStartup(t *testing.T) {
	path := filepath.Join(t.TempDir(), "enx.db")
	legacyKey := adapters.TrialIdentityKey{Kind: adapters.TrialIdentityEmail, HMAC: "legacy-digest"}
	emailKey := adapters.TrialIdentityKey{Kind: adapters.TrialIdentityEmail, HMAC: "shared-digest"}
	wechatKey := adapters.TrialIdentityKey{Kind: adapters.TrialIdentityWeChat, HMAC: emailKey.HMAC}
	const owner = "original-owner"
	ctx := t.Context()

	if !t.Run("populate previous schema", func(t *testing.T) {
		db := openPreviousTrialSchema(t, path)
		if err := schema.InitializeBillingSchema(db); err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&schema.User{Id: owner, AuthSubject: "original-subject", Name: "Original", Email: "owner@example.com", Status: "active"}).Error; err != nil {
			t.Fatal(err)
		}
		legacyTrialInsert(t, db, legacyKey.HMAC, owner, 123)
	}) {
		return
	}

	if !t.Run("upgrade and write new records", func(t *testing.T) {
		previous := sqlitex.DB
		t.Cleanup(func() { sqlitex.DB = previous })
		db, err := sqlitex.InitWithLogLevel(path, "error")
		if err != nil {
			t.Fatal(err)
		}
		closeTrialTestDB(t, db)
		users := adapters.NewUsers(db)
		if user, found, err := users.Get(ctx, owner); err != nil || !found ||
			user.AuthSubject != "original-subject" || user.Name != "Original" || user.Email != "owner@example.com" || user.Status != "active" {
			t.Fatalf("upgraded user = %+v, %t, %v", user, found, err)
		}
		if hmac, err := users.WeChatTrialIdentityHMAC(ctx, owner); err != nil || hmac != nil {
			t.Fatalf("upgraded user HMAC = %v, %v; want nil, nil", hmac, err)
		}

		grants := adapters.NewTrialGrantRecords(db)
		assertTrialRecord(t, grants, legacyKey, owner, 123)
		for _, key := range []adapters.TrialIdentityKey{emailKey, wechatKey} {
			recordTrial(t, grants, key, owner, 456)
		}
		if err := users.SetWeChatTrialIdentityHMAC(ctx, owner, &wechatKey.HMAC); err != nil {
			t.Fatal(err)
		}
		legacyTrialInsert(t, db, emailKey.HMAC, "ignored-owner", 789)
		legacyTrialInsert(t, db, "rollout-digest", "rollout-owner", 789)
		assertTrialRecord(t, grants, adapters.TrialIdentityKey{Kind: adapters.TrialIdentityEmail, HMAC: "rollout-digest"}, "rollout-owner", 789)
	}) {
		return
	}

	t.Run("previous startup can read and write after rollback", func(t *testing.T) {
		if err := schema.CheckBillingSchema(path); err != nil {
			t.Fatal(err)
		}
		db := openPreviousTrialSchema(t, path)
		if err := schema.InitializeBillingSchema(db); err != nil {
			t.Fatal(err)
		}
		legacyTrialInsert(t, db, emailKey.HMAC, "ignored-again", 999)
		legacyTrialInsert(t, db, "rollback-digest", "rollback-owner", 999)
		for _, want := range []schema.TrialGrant{
			{EmailHmac: legacyKey.HMAC, UserId: owner, GrantedAt: 123},
			{EmailHmac: emailKey.HMAC, UserId: owner, GrantedAt: 456},
			{EmailHmac: "rollback-digest", UserId: "rollback-owner", GrantedAt: 999},
		} {
			var got schema.TrialGrant
			if err := db.Take(&got, "email_hmac = ?", want.EmailHmac).Error; err != nil || got != want {
				t.Fatalf("legacy grant = %+v, %v; want %+v", got, err, want)
			}
		}
		assertTrialRecord(t, adapters.NewTrialGrantRecords(db), wechatKey, owner, 456)
		got, err := adapters.NewUsers(db).WeChatTrialIdentityHMAC(ctx, owner)
		if err != nil || got == nil || *got != wechatKey.HMAC {
			t.Fatalf("after legacy startup, WeChat trial identity HMAC = %v, %v", got, err)
		}
	})
}

func TestHardDeletionRemovesWeChatAssociationAndRetainsGrant(t *testing.T) {
	newAccountDB(t)
	seedAccount(t, "owner", "")
	ctx := t.Context()
	db := sqlitex.DB
	grants := adapters.NewTrialGrantRecords(db)
	users := adapters.NewUsers(db)
	key := adapters.TrialIdentityKey{Kind: adapters.TrialIdentityWeChat, HMAC: "wechat-digest"}
	if err := users.SetWeChatTrialIdentityHMAC(ctx, "owner", &key.HMAC); err != nil {
		t.Fatal(err)
	}
	recordTrial(t, grants, key, "owner", 123)
	if err := (Accounts{}).DeleteData(ctx, "owner"); err != nil {
		t.Fatal(err)
	}
	if hmac, err := users.WeChatTrialIdentityHMAC(ctx, "owner"); err != nil || hmac != nil {
		t.Fatalf("deleted user HMAC = %v, %v; want nil, nil", hmac, err)
	}
	assertTrialRecord(t, grants, key, "owner", 123)
}

// The existing User and TrialGrant models still represent the tables the
// previous startup migrated. Credit models let the fixture run billing startup.
func openPreviousTrialSchema(t *testing.T, path string) *gorm.DB {
	t.Helper()
	db, err := platformsqlitex.Open(path, "error")
	if err != nil {
		t.Fatal(err)
	}
	closeTrialTestDB(t, db)
	if err := db.AutoMigrate(&schema.User{}, &schema.TrialGrant{}, &schema.CreditAccount{}, &schema.CreditTransaction{}); err != nil {
		t.Fatal(err)
	}
	return db
}

func closeTrialTestDB(t *testing.T, db *gorm.DB) {
	t.Helper()
	raw, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := raw.Close(); err != nil {
			t.Error(err)
		}
	})
}

func legacyTrialInsert(t *testing.T, db *gorm.DB, digest, userID string, at int64) {
	t.Helper()
	const insert = "INSERT INTO trial_grants (email_hmac, user_id, granted_at) VALUES (?, ?, ?) ON CONFLICT(email_hmac) DO NOTHING"
	if err := db.Exec(insert, digest, userID, at).Error; err != nil {
		t.Fatal(err)
	}
}

func recordTrial(t *testing.T, grants *adapters.TrialGrantRecords, key adapters.TrialIdentityKey, userID string, at int64) {
	t.Helper()
	if inserted, err := grants.Record(t.Context(), key, userID, time.UnixMilli(at)); err != nil || !inserted {
		t.Fatalf("Record(%+v) = %t, %v; want true, nil", key, inserted, err)
	}
}

func assertTrialRecord(t *testing.T, grants *adapters.TrialGrantRecords, key adapters.TrialIdentityKey, userID string, at int64) {
	t.Helper()
	want := adapters.TrialGrantRecord{UserID: userID, GrantedAt: at}
	if got, found, err := grants.Lookup(t.Context(), key); err != nil || !found || got != want {
		t.Fatalf("Lookup(%+v) = %+v, %t, %v; want %+v", key, got, found, err, want)
	}
}
