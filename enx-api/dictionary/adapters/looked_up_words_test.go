//go:build integration

package adapters

import (
	"context"
	"reflect"
	"sort"
	"testing"

	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
)

func TestLookedUpWordsReturnsOnlyRequestedLookedUpWordsCaseInsensitively(t *testing.T) {
	db := sqlitextest.Open(t)
	deleted := int64(1)
	words := []sqlitex.Word{
		{Id: "w1", English: "Run"}, {Id: "w2", English: "hello"},
		{Id: "w3", English: "deleted", DeletedAt: &deleted},
		{Id: "w4", English: "unqueried"}, {Id: "w5", English: "other"},
		{Id: "w6", English: "outside"},
	}
	if err := db.Create(&words).Error; err != nil {
		t.Fatal(err)
	}
	rows := []sqlitex.UserDict{
		{UserId: "u1", WordId: "w1", QueryCount: 1},
		{UserId: "u1", WordId: "w2", QueryCount: 2, Known: true},
		{UserId: "u1", WordId: "w3", QueryCount: 1},
		{UserId: "u1", WordId: "w4", QueryCount: 0},
		{UserId: "u2", WordId: "w5", QueryCount: 1},
		{UserId: "u1", WordId: "w6", QueryCount: 1},
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	got, err := NewLookedUpWords(db).LookedUpWords(context.Background(), "u1", []string{"run", "HELLO", "deleted", "unqueried", "other", "missing"})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(got)
	if !reflect.DeepEqual(got, []string{"Run", "hello"}) {
		t.Fatalf("words %v, want [Run hello]", got)
	}

	got, err = NewLookedUpWords(db).LookedUpWords(context.Background(), "u1", []string{})
	if err != nil || len(got) != 0 {
		t.Fatalf("empty request: words %v, err %v, want no words and no error", got, err)
	}
}
