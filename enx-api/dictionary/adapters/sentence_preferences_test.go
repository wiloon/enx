package adapters

import (
	"context"
	"errors"
	"testing"

	"enx-api/dictionary"
	"enx-api/preferences"
)

type countingViews struct {
	views map[preferences.Key]preferences.View
	err   error
	reads int
}

func (c *countingViews) Get(context.Context, string) (map[preferences.Key]preferences.View, error) {
	c.reads++
	return c.views, c.err
}

func (c *countingViews) EffectiveEnum(context.Context, string, preferences.Key) (string, error) {
	return "", errors.New("a second read")
}

func TestSentencePreferencesReadsBothSettingsAtOnce(t *testing.T) {
	for _, tc := range []struct {
		name      string
		spanPairs any
		want      bool
	}{
		{"on", true, true},
		{"off", false, false},
		{"unavailable", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			views := &countingViews{views: map[preferences.Key]preferences.View{
				preferences.ExplanationLanguage: {Effective: preferences.ExplanationLanguageEnglish},
			}}
			if tc.spanPairs != nil {
				views.views[preferences.SentenceSpanPairs] = preferences.View{Effective: tc.spanPairs}
			}

			lang, spanPairs, err := ExplanationLanguages{Preferences: views}.SentencePreferences(context.Background(), "u1")

			if err != nil || lang != dictionary.LanguageEnglish || spanPairs != tc.want {
				t.Fatalf("SentencePreferences = %q, %v, %v; want en, %v", lang, spanPairs, err, tc.want)
			}
			if views.reads != 1 {
				t.Errorf("reads = %d, want 1", views.reads)
			}
		})
	}
}

func TestSentencePreferencesReportsAFailedRead(t *testing.T) {
	for name, views := range map[string]*countingViews{
		"read error":  {err: errors.New("db down")},
		"no language": {views: map[preferences.Key]preferences.View{}},
	} {
		t.Run(name, func(t *testing.T) {
			if _, _, err := (ExplanationLanguages{Preferences: views}).SentencePreferences(context.Background(), "u1"); err == nil {
				t.Fatal("want an error")
			}
		})
	}
}
