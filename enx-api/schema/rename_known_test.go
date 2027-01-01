package schema

import (
	"enx-api/schema/testdata/sqlitefixture"
	"path/filepath"
	"testing"
)

// #135: user_dicts.already_acquainted is renamed to known in place, keeping
// each user's flag.
func TestRenameUserDictsKnownColumn_KeepsTheFlag(t *testing.T) {
	db := sqlitefixture.Open(t, filepath.Join(t.TempDir(), "test.db"), "")
	if err := db.Exec(sqlitefixture.UncommentedAlreadyAcquaintedUserDictsDDL).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO user_dicts VALUES ('u1','w1',3,1,100,200), ('u1','w2',1,0,100,200)`).Error; err != nil {
		t.Fatal(err)
	}

	if err := renameUserDictsKnownColumn(db); err != nil {
		t.Fatalf("rename: %v", err)
	}
	if err := db.AutoMigrate(&UserDict{}); err != nil {
		t.Fatalf("AutoMigrate after rename: %v", err)
	}

	sqlitefixture.AssertRenamedUserDictRows(t, db)

	// A second start is a no-op.
	if err := renameUserDictsKnownColumn(db); err != nil {
		t.Fatalf("second rename: %v", err)
	}
}

func TestRenameUserDictsKnownColumn_FreshDatabase(t *testing.T) {
	db := sqlitefixture.Open(t, filepath.Join(t.TempDir(), "test.db"), "")
	if err := renameUserDictsKnownColumn(db); err != nil {
		t.Fatalf("rename on a database without user_dicts: %v", err)
	}
}
