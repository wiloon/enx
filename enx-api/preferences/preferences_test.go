package preferences

import (
	"context"
	"errors"
	"sync"
	"testing"

	"enx-api/entitlement"
)

type fakeStore struct {
	mu     sync.Mutex
	values map[Key]any
	err    error
}

func newFakeStore() *fakeStore { return &fakeStore{values: map[Key]any{}} }

func (f *fakeStore) Load(context.Context, string) (map[Key]any, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[Key]any, len(f.values))
	for k, v := range f.values {
		out[k] = v
	}
	return out, f.err
}

func (f *fakeStore) SaveIfAbsent(_ context.Context, _ string, key Key, value any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	if _, ok := f.values[key]; !ok {
		f.values[key] = value
	}
	return nil
}

func (f *fakeStore) Save(_ context.Context, _ string, key Key, value any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	f.values[key] = value
	return nil
}

func (f *fakeStore) Clear(_ context.Context, _ string, key Key) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	delete(f.values, key)
	return nil
}

func (f *fakeStore) LoadKey(_ context.Context, _ string, key Key) (any, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	v, ok := f.values[key]
	return v, ok, f.err
}

func TestEffectiveNoInferAppliesDefaultAndEntitlementAndWritesNothing(t *testing.T) {
	for _, tc := range []struct {
		name     string
		status   entitlement.Status
		explicit any
		want     any
	}{
		{"unset is the default", subscriber, nil, false},
		{"explicit on", topupOnly, true, true},
		{"explicit off", subscriber, false, false},
		{"lapsed user's stored on is not effective", free, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := newFakeStore()
			if tc.explicit != nil {
				store.values[SentenceSpanPairs] = tc.explicit
			}
			ctx := WithAcceptLanguage(context.Background(), "zh-CN")
			got, err := NewService(store, fakeEnt{status: tc.status}).EffectiveNoInfer(ctx, "u1", SentenceSpanPairs)
			if err != nil || got != tc.want {
				t.Fatalf("EffectiveNoInfer = %v, %v; want %v", got, err, tc.want)
			}
			if _, set := store.values[ExplanationLanguage]; set {
				t.Fatal("the explanation language was inferred and saved")
			}
		})
	}
}

func TestEffectiveNoInferRefusesAnUnknownKey(t *testing.T) {
	_, err := NewService(newFakeStore(), fakeEnt{status: subscriber}).EffectiveNoInfer(context.Background(), "u1", "nope")
	if !errors.Is(err, ErrUnknownKey) {
		t.Fatalf("err = %v, want ErrUnknownKey", err)
	}
}

type fakeEnt struct {
	status entitlement.Status
	err    error
}

func (f fakeEnt) Status(context.Context, string) (entitlement.Status, error) { return f.status, f.err }

var (
	subscriber = entitlement.Status{Subscribed: true, CanUseAI: true}
	topupOnly  = entitlement.Status{CanUseAI: true}
	free       = entitlement.Status{}
)

func get(t *testing.T, store *fakeStore, status entitlement.Status, key Key) View {
	t.Helper()
	views, err := NewService(store, fakeEnt{status: status}).Get(context.Background(), "u1")
	if err != nil {
		t.Fatal(err)
	}
	return views[key]
}

func TestAIWordFallbackDefaults(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status entitlement.Status
		want   View
	}{
		{"subscriber is on and may change it", subscriber, View{Effective: true, Editable: true}},
		{"top-up-only user may use AI but starts off", topupOnly, View{Effective: false, Editable: true}},
		{"free user is off and cannot change it", free, View{Effective: false, Editable: false}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := get(t, newFakeStore(), tc.status, AIWordFallback); got != tc.want {
				t.Fatalf("view = %+v, want %+v", got, tc.want)
			}
		})
	}
}

// ADR-103 Decision 5: span pairs cost more credit, so everyone starts off.
func TestSentenceSpanPairsIsOffUntilAnAIUserTurnsItOn(t *testing.T) {
	for _, tc := range []struct {
		name     string
		status   entitlement.Status
		explicit any
		want     View
	}{
		{"subscriber starts off", subscriber, nil, View{Effective: false, Editable: true}},
		{"top-up-only user turns it on", topupOnly, true, View{Value: true, Effective: true, Editable: true}},
		{"subscriber turns it off again", subscriber, false, View{Value: false, Effective: false, Editable: true}},
		{"lapsed user's stored on is not effective", free, true, View{Value: true, Effective: false, Editable: false}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := newFakeStore()
			if tc.explicit != nil {
				store.values["sentenceSpanPairs"] = tc.explicit
			}
			if got := get(t, store, tc.status, "sentenceSpanPairs"); got != tc.want {
				t.Fatalf("view = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestAIWordFallbackExplicitChoice(t *testing.T) {
	for _, tc := range []struct {
		name     string
		status   entitlement.Status
		explicit bool
		want     bool
	}{
		{"subscriber turns it off", subscriber, false, false},
		{"top-up-only user turns it on", topupOnly, true, true},
		// The lapse case: the stored choice survives, but the server stops
		// acting on it until the user is entitled again.
		{"lapsed user's stored on is not effective", free, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := newFakeStore()
			store.values[AIWordFallback] = tc.explicit
			got := get(t, store, tc.status, AIWordFallback)
			if got.Effective != tc.want {
				t.Fatalf("Effective = %v, want %v", got.Effective, tc.want)
			}
			if got.Value != tc.explicit {
				t.Fatalf("Value = %v, want the stored %v kept", got.Value, tc.explicit)
			}
		})
	}
}

func TestNoticeAckIsNotTiedToPayment(t *testing.T) {
	for _, status := range []entitlement.Status{subscriber, topupOnly, free} {
		got := get(t, newFakeStore(), status, AIWordFallbackNoticeAck)
		if got.Effective != false || !got.Editable {
			t.Fatalf("status %+v: view = %+v, want unset, effective false, editable", status, got)
		}
	}
	store := newFakeStore()
	store.values[AIWordFallbackNoticeAck] = true
	if got := get(t, store, free, AIWordFallbackNoticeAck); got.Effective != true {
		t.Fatal("a free user's acknowledged notice should be effective")
	}
}

func TestOnboardingCompletedDefaultsOffAndIsWritable(t *testing.T) {
	for _, status := range []entitlement.Status{subscriber, topupOnly, free} {
		got := get(t, newFakeStore(), status, OnboardingCompleted)
		if got.Value != nil || got.Effective != false || !got.Editable {
			t.Fatalf("status %+v: view = %+v, want unset, effective false, writable", status, got)
		}
	}
	store := newFakeStore()
	svc := NewService(store, fakeEnt{status: free})
	if err := svc.Update(context.Background(), "u1", map[string]any{"onboardingCompleted": true}); err != nil {
		t.Fatal(err)
	}
	if got := get(t, store, free, OnboardingCompleted); got.Effective != true {
		t.Fatal("a free user's completed onboarding should be effective")
	}
}

func TestUpdateStoresAndClears(t *testing.T) {
	store := newFakeStore()
	svc := NewService(store, fakeEnt{status: subscriber})
	ctx := context.Background()

	if err := svc.Update(ctx, "u1", map[string]any{"aiWordFallback": false}); err != nil {
		t.Fatal(err)
	}
	if v, ok := store.values[AIWordFallback]; !ok || v != false {
		t.Fatalf("stored = %v/%v, want an explicit false", v, ok)
	}
	if err := svc.Update(ctx, "u1", map[string]any{"aiWordFallback": nil}); err != nil {
		t.Fatal(err)
	}
	if _, ok := store.values[AIWordFallback]; ok {
		t.Fatal("a null change should clear the stored value")
	}
}

func TestUpdateLeavesUntouchedKeysAlone(t *testing.T) {
	store := newFakeStore()
	store.values[AIWordFallback] = false
	svc := NewService(store, fakeEnt{status: subscriber})
	if err := svc.Update(context.Background(), "u1", map[string]any{"aiWordFallbackNoticeAck": true}); err != nil {
		t.Fatal(err)
	}
	if v, ok := store.values[AIWordFallback]; !ok || v != false {
		t.Fatal("a key absent from the request must not change")
	}
}

func TestUpdateRejections(t *testing.T) {
	for _, tc := range []struct {
		name    string
		status  entitlement.Status
		changes map[string]any
		want    error
	}{
		{"unknown key", subscriber, map[string]any{"nope": true}, ErrUnknownKey},
		{"free user cannot change the AI fallback", free, map[string]any{"aiWordFallback": true}, ErrNotEditable},
		{"free user cannot clear it either", free, map[string]any{"aiWordFallback": nil}, ErrNotEditable},
		{
			// Validation happens before any write: the editable key in the
			// same request must not be applied.
			"one bad key rejects the whole request", free,
			map[string]any{"aiWordFallbackNoticeAck": true, "aiWordFallback": true}, ErrNotEditable,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := newFakeStore()
			err := NewService(store, fakeEnt{status: tc.status}).Update(context.Background(), "u1", tc.changes)
			if !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
			if len(store.values) != 0 {
				t.Fatalf("a rejected update wrote %v", store.values)
			}
		})
	}
}

func TestEffective(t *testing.T) {
	ctx := context.Background()
	svc := NewService(newFakeStore(), fakeEnt{status: subscriber})
	if on, err := svc.Effective(ctx, "u1", AIWordFallback); err != nil || !on {
		t.Fatalf("Effective = %v, %v, want true for a subscriber", on, err)
	}
	if _, err := svc.Effective(ctx, "u1", Key("nope")); !errors.Is(err, ErrUnknownKey) {
		t.Fatalf("err = %v, want ErrUnknownKey", err)
	}
}

func TestErrorsFromDependenciesSurface(t *testing.T) {
	boom := errors.New("db down")
	ctx := context.Background()
	if _, err := NewService(newFakeStore(), fakeEnt{err: boom}).Get(ctx, "u1"); !errors.Is(err, boom) {
		t.Fatalf("entitlement error: err = %v", err)
	}
	failing := newFakeStore()
	failing.err = boom
	if _, err := NewService(failing, fakeEnt{status: subscriber}).Get(ctx, "u1"); !errors.Is(err, boom) {
		t.Fatalf("store error on Get: err = %v", err)
	}
	if err := NewService(failing, fakeEnt{status: subscriber}).Update(ctx, "u1", map[string]any{"aiWordFallback": true}); !errors.Is(err, boom) {
		t.Fatalf("store error on Update: err = %v", err)
	}
}

func TestExplanationLanguageDefaultsToEnglishForEveryone(t *testing.T) {
	for _, status := range []entitlement.Status{subscriber, topupOnly, free} {
		got := get(t, newFakeStore(), status, ExplanationLanguage)
		want := View{Effective: "en", Editable: true}
		if got != want {
			t.Fatalf("status %+v: view = %+v, want %+v", status, got, want)
		}
	}
}

func TestExplanationLanguageIsStoredReadBackAndCleared(t *testing.T) {
	store := newFakeStore()
	svc := NewService(store, fakeEnt{status: free})
	ctx := context.Background()

	if err := svc.Update(ctx, "u1", map[string]any{"explanationLanguage": "en"}); err != nil {
		t.Fatal(err)
	}
	if got := get(t, store, free, ExplanationLanguage); got.Value != "en" || got.Effective != "en" {
		t.Fatalf("view = %+v, want en stored and effective", got)
	}
	if err := svc.Update(ctx, "u1", map[string]any{"explanationLanguage": nil}); err != nil {
		t.Fatal(err)
	}
	if got := get(t, store, free, ExplanationLanguage); got.Value != nil || got.Effective != "en" {
		t.Fatalf("view after null = %+v, want the default", got)
	}
}

func TestUpdateRejectsInvalidValuesAndWritesNothing(t *testing.T) {
	for _, tc := range []struct {
		name    string
		changes map[string]any
		want    error
	}{
		{"a language not on the list", map[string]any{"explanationLanguage": "zh-Hant"}, ErrInvalidValue},
		{"a boolean for the enum key", map[string]any{"explanationLanguage": true}, ErrInvalidValue},
		{"a string for a boolean key", map[string]any{"aiWordFallback": "en"}, ErrInvalidValue},
		{"a number for a boolean key", map[string]any{"onboardingCompleted": float64(1)}, ErrInvalidValue},
		{"unknown onboarding outcome", map[string]any{"onboardingOutcome": "other"}, ErrInvalidValue},
		{"boolean onboarding outcome", map[string]any{"onboardingOutcome": true}, ErrInvalidValue},
		{"string checklist dismissal", map[string]any{"homeOnboardingChecklistDismissed": "true"}, ErrInvalidValue},
		{"an unknown key whatever its value", map[string]any{"nope": "en"}, ErrUnknownKey},
		{
			"one bad value rejects the other keys too",
			map[string]any{"onboardingCompleted": true, "aiWordFallback": true, "explanationLanguage": "fr"},
			ErrInvalidValue,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// Map order is random, so repeat: a write before the bad key is
			// checked would show up in one of the runs.
			for range 20 {
				store := newFakeStore()
				err := NewService(store, fakeEnt{status: subscriber}).Update(context.Background(), "u1", tc.changes)
				if !errors.Is(err, tc.want) {
					t.Fatalf("err = %v, want %v", err, tc.want)
				}
				if len(store.values) != 0 {
					t.Fatalf("a rejected update wrote %v", store.values)
				}
			}
		})
	}
}

func TestAnInvalidValueIsReportedBeforeEditability(t *testing.T) {
	err := NewService(newFakeStore(), fakeEnt{status: free}).
		Update(context.Background(), "u1", map[string]any{"aiWordFallback": "yes"})
	if !errors.Is(err, ErrInvalidValue) {
		t.Fatalf("err = %v, want ErrInvalidValue", err)
	}
}

func TestStoredValueNoLongerAllowedReadsAsUnset(t *testing.T) {
	for _, tc := range []struct {
		name   string
		key    Key
		stored any
		want   View
	}{
		{"a language no longer allowed", ExplanationLanguage, "fr", View{Effective: "en", Editable: true}},
		{"a boolean under the enum key", ExplanationLanguage, true, View{Effective: "en", Editable: true}},
		{"a string under a boolean key", AIWordFallback, "yes", View{Effective: true, Editable: true}},
		{"a JSON null row", OnboardingCompleted, nil, View{Effective: false, Editable: true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := newFakeStore()
			store.values[tc.key] = tc.stored
			if got := get(t, store, subscriber, tc.key); got != tc.want {
				t.Fatalf("view = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestEffectiveRefusesAnEnumKey(t *testing.T) {
	svc := NewService(newFakeStore(), fakeEnt{status: subscriber})
	if on, err := svc.Effective(context.Background(), "u1", ExplanationLanguage); err == nil {
		t.Fatalf("Effective = %v with no error, want an error for a non-boolean key", on)
	}
}

func TestEffectiveEnum(t *testing.T) {
	ctx := context.Background()
	store := newFakeStore()
	svc := NewService(store, fakeEnt{status: free})

	if got, err := svc.EffectiveEnum(ctx, "u1", ExplanationLanguage); err != nil || got != ExplanationLanguageEnglish {
		t.Fatalf("unset = %q, %v; want en", got, err)
	}
	if err := svc.Update(ctx, "u1", map[string]any{string(ExplanationLanguage): ExplanationLanguageEnglish}); err != nil {
		t.Fatal(err)
	}
	if got, err := svc.EffectiveEnum(ctx, "u1", ExplanationLanguage); err != nil || got != ExplanationLanguageEnglish {
		t.Fatalf("stored = %q, %v; want en", got, err)
	}
	for _, key := range []Key{AIWordFallback, "noSuchKey"} {
		if got, err := svc.EffectiveEnum(ctx, "u1", key); err == nil {
			t.Errorf("EffectiveEnum(%s) = %q, want an error", key, got)
		}
	}
}

func TestOnboardingPreferences(t *testing.T) {
	for _, status := range []entitlement.Status{free, topupOnly, subscriber} {
		store := newFakeStore()
		svc := NewService(store, fakeEnt{status: status})
		ctx := context.Background()
		update := func(key string, value any) {
			t.Helper()
			if err := svc.Update(ctx, "u1", map[string]any{key: value}); err != nil {
				t.Fatal(err)
			}
		}
		check := func(outcome, dismissal, legacy View) {
			t.Helper()
			views, err := svc.Get(ctx, "u1")
			if err != nil {
				t.Fatal(err)
			}
			for key, want := range map[Key]View{"onboardingOutcome": outcome, "homeOnboardingChecklistDismissed": dismissal, OnboardingCompleted: legacy} {
				if got := views[key]; got != want {
					t.Fatalf("%s = %+v, want %+v", key, got, want)
				}
			}
		}
		explicit := func(value any) View { return View{Value: value, Effective: value, Editable: true} }
		outcomeDefault := View{Effective: "unset", Editable: true}
		boolDefault := View{Effective: false, Editable: true}
		check(outcomeDefault, boolDefault, boolDefault)
		update("onboardingCompleted", true)
		check(outcomeDefault, boolDefault, explicit(true))
		update("homeOnboardingChecklistDismissed", true)
		check(outcomeDefault, explicit(true), explicit(true))
		for _, outcome := range []string{"unset", "skipped", "completed"} {
			update("onboardingOutcome", outcome)
			check(explicit(outcome), explicit(true), explicit(true))
		}
		update("homeOnboardingChecklistDismissed", false)
		check(explicit("completed"), explicit(false), explicit(true))
		update("onboardingOutcome", nil)
		check(outcomeDefault, explicit(false), explicit(true))
		update("homeOnboardingChecklistDismissed", nil)
		check(outcomeDefault, boolDefault, explicit(true))
	}
}
