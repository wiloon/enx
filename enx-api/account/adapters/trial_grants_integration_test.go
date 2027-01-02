//go:build integration

package adapters_test

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"

	"enx-api/account/adapters"
	"enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func TestFreshUsersCanHaveNoWeChatTrialIdentity(t *testing.T) {
	db := sqlitextest.Open(t)
	if err := db.Create(&schema.User{Id: "owner", AuthSubject: "subject"}).Error; err != nil {
		t.Fatal(err)
	}

	var key *string
	row := db.Raw("SELECT wechat_trial_identity_hmac FROM users WHERE id = ?", "owner").Row()
	if err := row.Scan(&key); err != nil {
		t.Fatal(err)
	}
	if key != nil {
		t.Fatalf("expected NULL WeChat trial identity HMAC, got %q", *key)
	}
}

func TestTrialGrantRecordKeepsTheFirstOwnerWithinEachKind(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := context.Background()
	grants := adapters.NewTrialGrantRecords(db)
	at := time.UnixMilli(1234)
	for _, kind := range []adapters.TrialIdentityKind{adapters.TrialIdentityEmail, adapters.TrialIdentityWeChat} {
		t.Run(string(kind), func(t *testing.T) {
			key := adapters.TrialIdentityKey{Kind: kind, HMAC: "shared-digest"}
			owner := string(kind) + "-owner"
			mustRecordTrialGrant(t, grants, ctx, key, owner, at, true)
			mustRecordTrialGrant(t, grants, ctx, key, owner, at, false)
			mustRecordTrialGrant(t, grants, ctx, key, "different-owner", at.Add(time.Hour), false)
		})
	}
	for _, kind := range []adapters.TrialIdentityKind{adapters.TrialIdentityEmail, adapters.TrialIdentityWeChat} {
		key := adapters.TrialIdentityKey{Kind: kind, HMAC: "shared-digest"}
		want := adapters.TrialGrantRecord{UserID: string(kind) + "-owner", GrantedAt: 1234}
		got, found, err := grants.Lookup(ctx, key)
		if err != nil || !found || got != want {
			t.Fatalf("Lookup(%+v) = %+v, %t, %v; want %+v", key, got, found, err, want)
		}
	}
}

func mustRecordTrialGrant(t *testing.T, grants *adapters.TrialGrantRecords, ctx context.Context, key adapters.TrialIdentityKey, userID string, at time.Time, want bool) {
	t.Helper()
	if inserted, err := grants.Record(ctx, key, userID, at); err != nil || inserted != want {
		t.Fatalf("Record(%+v, %s) = %t, %v; want %t, nil", key, userID, inserted, err, want)
	}
}

func TestTrialGrantResetAffectsOnlyTheSelectedKey(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := context.Background()
	grants := adapters.NewTrialGrantRecords(db)
	keys := []adapters.TrialIdentityKey{
		{Kind: adapters.TrialIdentityEmail, HMAC: "shared-digest"},
		{Kind: adapters.TrialIdentityWeChat, HMAC: "shared-digest"},
		{Kind: adapters.TrialIdentityWeChat, HMAC: "other-digest"},
	}
	for _, reset := range keys[:2] {
		t.Run(string(reset.Kind), func(t *testing.T) {
			for _, key := range keys {
				if _, err := grants.Record(ctx, key, "owner", time.UnixMilli(1)); err != nil {
					t.Fatal(err)
				}
			}
			if err := grants.Reset(ctx, reset); err != nil {
				t.Fatal(err)
			}
			for _, key := range keys {
				if _, found, err := grants.Lookup(ctx, key); err != nil || found != (key != reset) {
					t.Fatalf("after reset of %+v, Lookup(%+v) found = %t, err = %v", reset, key, found, err)
				}
			}
		})
	}
}

func TestUserWeChatTrialIdentityCanBeSetAndCleared(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := t.Context()
	const userID = "owner"
	if err := db.Create(&schema.User{Id: userID, AuthSubject: "subject"}).Error; err != nil {
		t.Fatal(err)
	}
	users := adapters.NewUsers(db)
	digest := "wechat-digest"
	for _, want := range []*string{&digest, nil} {
		if err := users.SetWeChatTrialIdentityHMAC(ctx, userID, want); err != nil {
			t.Fatal(err)
		}
		got, err := users.WeChatTrialIdentityHMAC(ctx, userID)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("WeChatTrialIdentityHMAC = %v, %v; want %v", got, err, want)
		}
	}
}

func TestTrialGrantStorageUsesTheCallerTransaction(t *testing.T) {
	db := sqlitextest.Open(t)
	ctx := t.Context()
	userID := "owner"
	if err := db.Create(&schema.User{Id: userID, AuthSubject: "subject"}).Error; err != nil {
		t.Fatal(err)
	}
	oldKey := adapters.TrialIdentityKey{Kind: adapters.TrialIdentityEmail, HMAC: "old-digest"}
	newKey := adapters.TrialIdentityKey{Kind: adapters.TrialIdentityWeChat, HMAC: "new-digest"}
	grants := adapters.NewTrialGrantRecords(db)
	at := time.UnixMilli(1234)
	mustRecordTrialGrant(t, grants, ctx, oldKey, userID, at, true)

	rollback := errors.New("roll back trial storage writes")
	err := db.Transaction(func(tx *gorm.DB) error {
		transactionGrants := adapters.NewTrialGrantRecords(tx)
		mustRecordTrialGrant(t, transactionGrants, ctx, newKey, userID, at, true)
		if _, found, err := transactionGrants.Lookup(ctx, newKey); err != nil || !found {
			return fmt.Errorf("transaction could not see its grant: found = %t, err = %v", found, err)
		}
		if err := transactionGrants.Reset(ctx, oldKey); err != nil {
			return err
		}
		if err := adapters.NewUsers(tx).SetWeChatTrialIdentityHMAC(ctx, userID, &newKey.HMAC); err != nil {
			return err
		}
		return rollback
	})
	if !errors.Is(err, rollback) {
		t.Fatalf("Transaction = %v; want %v", err, rollback)
	}
	for _, key := range []adapters.TrialIdentityKey{oldKey, newKey} {
		if _, found, err := grants.Lookup(ctx, key); err != nil || found != (key == oldKey) {
			t.Fatalf("after rollback, Lookup(%+v) found = %t, err = %v", key, found, err)
		}
	}
	if got, err := adapters.NewUsers(db).WeChatTrialIdentityHMAC(ctx, userID); err != nil || got != nil {
		t.Fatalf("after rollback, WeChatTrialIdentityHMAC = %v, %v; want nil, nil", got, err)
	}
}
