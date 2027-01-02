package adapters

import (
	"context"
	"testing"

	"enx-api/entitlement"
	"enx-api/preferences"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func TestTableSaveLoadClear(t *testing.T) {
	ctx := context.Background()
	tbl := NewTable(sqlitextest.Open(t))

	if got, err := tbl.Load(ctx, "u1"); err != nil || len(got) != 0 {
		t.Fatalf("empty Load = %v, %v", got, err)
	}
	if err := tbl.Save(ctx, "u1", preferences.AIWordFallback, true); err != nil {
		t.Fatal(err)
	}
	// Saving again overwrites rather than failing on the primary key.
	if err := tbl.Save(ctx, "u1", preferences.AIWordFallback, false); err != nil {
		t.Fatal(err)
	}
	if err := tbl.Save(ctx, "u2", preferences.AIWordFallback, true); err != nil {
		t.Fatal(err)
	}

	got, err := tbl.Load(ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[preferences.AIWordFallback] != false {
		t.Fatalf("u1 Load = %v, want only an explicit false", got)
	}

	if err := tbl.Clear(ctx, "u1", preferences.AIWordFallback); err != nil {
		t.Fatal(err)
	}
	if got, _ := tbl.Load(ctx, "u1"); len(got) != 0 {
		t.Fatalf("Load after Clear = %v, want empty", got)
	}
	if got, _ := tbl.Load(ctx, "u2"); got[preferences.AIWordFallback] != true {
		t.Fatal("clearing u1 must not touch u2")
	}
	if err := tbl.Clear(ctx, "u1", preferences.AIWordFallback); err != nil {
		t.Fatalf("clearing a missing key: %v", err)
	}
}

func TestTableLoadKeyReturnsOnlyTheRequestedRow(t *testing.T) {
	ctx := context.Background()
	tbl := NewTable(sqlitextest.Open(t))
	for _, save := range []struct {
		user  string
		key   preferences.Key
		value any
	}{
		{"u1", preferences.SentenceSpanPairs, true},
		{"u1", preferences.ExplanationLanguage, "en"},
		{"u2", preferences.SentenceSpanPairs, false},
	} {
		if err := tbl.Save(ctx, save.user, save.key, save.value); err != nil {
			t.Fatal(err)
		}
	}

	if v, ok, err := tbl.LoadKey(ctx, "u1", preferences.SentenceSpanPairs); err != nil || !ok || v != true {
		t.Fatalf("LoadKey = %v, %v, %v; want true, true, nil", v, ok, err)
	}
	if v, ok, err := tbl.LoadKey(ctx, "u2", preferences.SentenceSpanPairs); err != nil || !ok || v != false {
		t.Fatalf("LoadKey for u2 = %v, %v, %v; want false, true, nil", v, ok, err)
	}
	if v, ok, err := tbl.LoadKey(ctx, "u3", preferences.SentenceSpanPairs); err != nil || ok || v != nil {
		t.Fatalf("LoadKey for a user with no rows = %v, %v, %v; want nil, false, nil", v, ok, err)
	}
	if v, ok, err := tbl.LoadKey(ctx, "u1", preferences.AIWordFallback); err != nil || ok || v != nil {
		t.Fatalf("LoadKey of a missing key = %v, %v, %v; want nil, false, nil", v, ok, err)
	}
}

func TestTableSavesAStringValue(t *testing.T) {
	ctx := context.Background()
	tbl := NewTable(sqlitextest.Open(t))

	if err := tbl.Save(ctx, "u1", preferences.ExplanationLanguage, "en"); err != nil {
		t.Fatal(err)
	}
	got, err := tbl.Load(ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[preferences.ExplanationLanguage] != "en" {
		t.Fatalf("Load = %v, want explanationLanguage en", got)
	}
	if err := tbl.Clear(ctx, "u1", preferences.ExplanationLanguage); err != nil {
		t.Fatal(err)
	}
	if got, _ := tbl.Load(ctx, "u1"); len(got) != 0 {
		t.Fatalf("Load after Clear = %v, want empty", got)
	}
}

func TestTableLoadSkipsRowsThatAreNotJSON(t *testing.T) {
	db := sqlitextest.Open(t)
	for key, value := range map[string]string{"aiWordFallback": `yes`, "explanationLanguage": `"en"`} {
		if err := db.Create(&sqlitex.UserPreference{
			UserId: "u1", Key: key, Value: value, UpdatedAt: 1,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	got, err := NewTable(db).Load(context.Background(), "u1")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[preferences.ExplanationLanguage] != "en" {
		t.Fatalf("Load = %v, want only the JSON row", got)
	}
}

func TestTableUsesTheHandleItWasBuiltOn(t *testing.T) {
	first := sqlitextest.Open(t)
	// Open points the global at the handle it opened last.
	second := sqlitextest.Open(t)
	ctx := context.Background()
	tbl := NewTable(first)
	count := func(db *gorm.DB) (rows int64) {
		t.Helper()
		if err := db.Model(&sqlitex.UserPreference{}).Count(&rows).Error; err != nil {
			t.Fatal(err)
		}
		return rows
	}

	if err := tbl.Save(ctx, "u1", preferences.AIWordFallback, true); err != nil {
		t.Fatal(err)
	}
	if a, b := count(first), count(second); a != 1 || b != 0 {
		t.Errorf("after Save: %d rows in the first database and %d in the second, want 1 and 0", a, b)
	}
	got, err := tbl.Load(ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	if got[preferences.AIWordFallback] != true {
		t.Errorf("Load = %v, want the first database's value", got)
	}
	if err := tbl.Clear(ctx, "u1", preferences.AIWordFallback); err != nil {
		t.Fatal(err)
	}
	if rows := count(first); rows != 0 {
		t.Errorf("after Clear: %d rows in the first database, want 0", rows)
	}
}

func TestTableSaveIfAbsentKeepsTheFirstValueUnderConcurrency(t *testing.T) {
	ctx := context.Background()
	tbl := NewTable(sqlitextest.Open(t))

	values := []string{"zh-Hans", "en", "en", "zh-Hans", "en", "zh-Hans"}
	errs := make(chan error, len(values))
	for _, value := range values {
		go func() { errs <- tbl.SaveIfAbsent(ctx, "u1", preferences.ExplanationLanguage, value) }()
	}
	for range values {
		if err := <-errs; err != nil {
			t.Fatalf("SaveIfAbsent: %v", err)
		}
	}
	first, err := tbl.Load(ctx, "u1")
	if err != nil || len(first) != 1 {
		t.Fatalf("Load = %v, %v; want one row", first, err)
	}

	if err := tbl.SaveIfAbsent(ctx, "u1", preferences.ExplanationLanguage, "fr"); err != nil {
		t.Fatal(err)
	}
	if got, _ := tbl.Load(ctx, "u1"); got[preferences.ExplanationLanguage] != first[preferences.ExplanationLanguage] {
		t.Fatalf("SaveIfAbsent overwrote %v with %v", first, got)
	}
}

func TestOnboardingPreferencesAreAccountScoped(t *testing.T) {
	ctx := context.Background()
	svc := preferences.NewService(NewTable(sqlitextest.Open(t)), accountEntitlements{})
	changes := map[string]any{"onboardingOutcome": "skipped", "homeOnboardingChecklistDismissed": true}
	if err := svc.Update(ctx, "u1", changes); err != nil {
		t.Fatal(err)
	}
	views, err := svc.Get(ctx, "u2")
	if err != nil {
		t.Fatal(err)
	}
	for key, effective := range map[preferences.Key]any{"onboardingOutcome": "unset", "homeOnboardingChecklistDismissed": false} {
		if got := views[key]; got != (preferences.View{Effective: effective, Editable: true}) {
			t.Fatalf("%s leaked to u2: %+v", key, got)
		}
	}
}

type accountEntitlements struct{}

func (accountEntitlements) Status(context.Context, string) (entitlement.Status, error) {
	return entitlement.Status{}, nil
}
