package schema

import (
	"enx-api/schema/testdata/sqlitefixture"
	"path/filepath"
	"strings"
	"testing"
)

// user_dicts as created by the original P2P-sync migration: inline "--" field
// comments in the DDL that glebarez AutoMigrate mis-parses when it rebuilds
// the table, failing with "table user_dicts__temp has no column named 1" and
// aborting the whole AutoMigrate call before the billing models are reached.
func TestRepairUserDictsTableDDL(t *testing.T) {
	db := sqlitefixture.Open(t, filepath.Join(t.TempDir(), "test.db"), "")
	if err := db.Exec(sqlitefixture.CommentedUserDictsDDL).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO user_dicts (user_id, word_id, query_count, already_acquainted, created_at, updated_at) VALUES ('u1','w1',3,1,100,200)`).Error; err != nil {
		t.Fatal(err)
	}

	if err := db.AutoMigrate(&UserDict{}, &Subscription{}, &CreditAccount{}); err == nil {
		t.Fatal("expected AutoMigrate to fail on commented user_dicts DDL")
	}

	if err := repairUserDictsTableDDLIfNeeded(db); err != nil {
		t.Fatalf("repair: %v", err)
	}

	var createSQL string
	if err := db.Raw(`SELECT sql FROM sqlite_master WHERE type='table' AND name='user_dicts'`).Scan(&createSQL).Error; err != nil {
		t.Fatal(err)
	}
	if strings.Contains(createSQL, "--") {
		t.Fatalf("DDL still has comments: %s", createSQL)
	}

	// AutoMigrate now completes and reaches the billing models.
	if err := db.AutoMigrate(&UserDict{}, &Subscription{}, &CreditAccount{}, &CreditTransaction{}, &LookupEvent{}); err != nil {
		t.Fatalf("AutoMigrate after repair: %v", err)
	}
	for _, tbl := range []string{"subscriptions", "credit_accounts", "credit_transactions", "lookup_events"} {
		var n int64
		if err := db.Raw(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?`, tbl).Scan(&n).Error; err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Fatalf("table %s not created after repair", tbl)
		}
	}

	// Row preserved, values intact.
	sqlitefixture.AssertCommentedUserDictRowPreserved(t, db)

	// Second call is a no-op.
	if err := repairUserDictsTableDDLIfNeeded(db); err != nil {
		t.Fatalf("second repair: %v", err)
	}
}
