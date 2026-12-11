package preferences

import (
	"context"
	"sync"
	"testing"
)

func TestExplanationLanguageFromAcceptLanguage(t *testing.T) {
	for _, tc := range []struct {
		header string
		want   string
		ok     bool
	}{
		{"zh-CN,zh;q=0.9,en;q=0.8", "zh-Hans", true},
		{"zh", "zh-Hans", true},
		{"zh-TW", "zh-Hans", true},
		{"zh-Hant-HK", "zh-Hans", true},
		{"ZH-cn", "zh-Hans", true},
		{" zh-CN ;q=0.9", "zh-Hans", true},
		{"en-US,en;q=0.9", "en", true},
		{"ja", "en", true},
		{"en-US,zh-CN;q=0.9", "en", true},
		{"zhx-CN", "en", true},
		{"", "", false},
		{"   ", "", false},
		{"*", "", false},
		{";q=0.5", "", false},
		{",zh-CN", "", false},
		{"zh_CN", "", false},
		{"not a tag", "", false},
		{"zh--CN", "", false},
		{"123", "", false},
		{"toolongsubtag-x", "", false},
	} {
		got, ok := ExplanationLanguageFromAcceptLanguage(tc.header)
		if got != tc.want || ok != tc.ok {
			t.Errorf("%q = %q, %v; want %q, %v", tc.header, got, ok, tc.want, tc.ok)
		}
	}
}

func TestFirstReadInfersAndStoresTheExplanationLanguage(t *testing.T) {
	store := newFakeStore()
	svc := NewService(store, fakeEnt{status: free})
	ctx := WithAcceptLanguage(context.Background(), "zh-CN,zh;q=0.9,en;q=0.8")

	views, err := svc.Get(ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	if got := views[ExplanationLanguage]; got.Value != "zh-Hans" || got.Effective != "zh-Hans" {
		t.Fatalf("view = %+v, want zh-Hans as value and effective", got)
	}
	if store.values[ExplanationLanguage] != "zh-Hans" {
		t.Fatalf("stored = %v, want zh-Hans", store.values[ExplanationLanguage])
	}

	// Once stored it is an ordinary value: a later header is ignored.
	later := WithAcceptLanguage(context.Background(), "en-US")
	if got, err := svc.EffectiveEnum(later, "u1", ExplanationLanguage); err != nil || got != "zh-Hans" {
		t.Fatalf("second read = %q, %v; want the stored zh-Hans", got, err)
	}
}

func TestFirstReadWithoutUsableHeaderStoresNothingAndAnswersEnglish(t *testing.T) {
	for _, header := range []string{"", "*", "zh_CN"} {
		store := newFakeStore()
		svc := NewService(store, fakeEnt{status: free})
		views, err := svc.Get(WithAcceptLanguage(context.Background(), header), "u1")
		if err != nil {
			t.Fatal(err)
		}
		if got := views[ExplanationLanguage]; got.Value != nil || got.Effective != "en" {
			t.Errorf("header %q: view = %+v, want unset and en", header, got)
		}
		if len(store.values) != 0 {
			t.Errorf("header %q: stored %v, want nothing", header, store.values)
		}
	}

	// A later request with a usable header settles it.
	store := newFakeStore()
	svc := NewService(store, fakeEnt{status: free})
	if _, err := svc.Get(context.Background(), "u1"); err != nil {
		t.Fatal(err)
	}
	got, err := svc.EffectiveEnum(WithAcceptLanguage(context.Background(), "zh-CN"), "u1", ExplanationLanguage)
	if err != nil || got != "zh-Hans" || store.values[ExplanationLanguage] != "zh-Hans" {
		t.Fatalf("later read = %q, %v, stored %v; want zh-Hans stored", got, err, store.values[ExplanationLanguage])
	}
}

func TestInferenceLeavesAnExistingRowAlone(t *testing.T) {
	for _, stored := range []any{"en", "fr", nil} {
		store := newFakeStore()
		store.values[ExplanationLanguage] = stored
		ctx := WithAcceptLanguage(context.Background(), "zh-CN")
		if _, err := NewService(store, fakeEnt{status: free}).Get(ctx, "u1"); err != nil {
			t.Fatal(err)
		}
		if store.values[ExplanationLanguage] != stored {
			t.Errorf("stored %v became %v", stored, store.values[ExplanationLanguage])
		}
	}
}

func TestConcurrentFirstReadsLeaveOneStoredValue(t *testing.T) {
	store := newFakeStore()
	svc := NewService(store, fakeEnt{status: free})
	headers := []string{"zh-CN", "en-US", "ja", "zh-TW"}
	results := make([]string, len(headers))
	var wg sync.WaitGroup
	for i, header := range headers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, err := svc.EffectiveEnum(WithAcceptLanguage(context.Background(), header), "u1", ExplanationLanguage)
			if err != nil {
				t.Errorf("%s: %v", header, err)
			}
			results[i] = got
		}()
	}
	wg.Wait()
	stored, _ := store.values[ExplanationLanguage].(string)
	if stored == "" {
		t.Fatal("nothing stored")
	}
	for i, got := range results {
		if got != stored {
			t.Errorf("%s answered %q, stored value is %q", headers[i], got, stored)
		}
	}
}
