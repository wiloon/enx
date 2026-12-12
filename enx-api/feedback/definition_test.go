package feedback_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"enx-api/feedback"
)

type submissionStore struct {
	feedback.Store
	records []feedback.Record
}

func (s *submissionStore) Admit(_ context.Context, submit func(feedback.Admission) error) error {
	return submit(s)
}

func (s *submissionStore) HasPageReportSince(string, string, string, time.Time) (bool, error) {
	return false, nil
}

func (s *submissionStore) HasArticleChoice(string, string, string) (bool, error) {
	return false, nil
}

func (s *submissionStore) CountCreated(userID string, from, to time.Time) (int64, error) {
	var count int64
	for _, r := range s.records {
		if r.UserID == userID && !r.CreatedAt.Before(from) && r.CreatedAt.Before(to) {
			count++
		}
	}
	return count, nil
}

func (s *submissionStore) Insert(r feedback.Record) error {
	s.records = append(s.records, r)
	return nil
}

const definitionDetails = `{"word":"run","origin":"ecdict","explanationLanguage":"zh-Hans","definition":"跑","category":"wrong_meaning"}`
const definitionBody = `{"kind":"definition","details":` + definitionDetails + `}`

func definitionService(store *submissionStore, notifier feedback.Notifier) *feedback.Service {
	return feedback.NewService(store, notifier, 50, func() time.Time { return today })
}

func storedDefinition(t *testing.T, sub feedback.Submission, notifier *recordingNotifier) feedback.Record {
	t.Helper()
	store := &submissionStore{}
	sub.Kind = feedback.KindDefinition
	recorded, err := definitionService(store, notifier).Submit(context.Background(), "u1", sub)
	if err != nil || !recorded || len(store.records) != 1 {
		t.Fatalf("recorded = %v, err = %v, records = %d, want one stored record", recorded, err, len(store.records))
	}
	return store.records[0]
}

func wantJSONFields(t *testing.T, raw json.RawMessage, want map[string]any) {
	t.Helper()
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("JSON = %s, want fields %v", raw, want)
	}
}

func TestSubmitStoresDefinitionFeedback(t *testing.T) {
	notifier := &recordingNotifier{}
	comment := "  This sense is missing.  "
	sub := feedback.Submission{
		URL:     "https://User:pw@X.com/unsub/jane@example.com/p?s=20#top",
		Text:    &comment,
		Context: json.RawMessage(extensionContext),
		Details: json.RawMessage(`{
			"word":" run ", "wordId":" 61b2c0e1-a997-4b20-a19f-ed236ff38661 ",
			"origin":" wiktionary ", "explanationLanguage":" en ",
			"definition":" to move quickly on foot ", "category":" wrong_language ",
			"sentence":"original sentence", "pageText":"original page"
		}`),
	}
	r := storedDefinition(t, sub, notifier)
	if r.Kind != feedback.KindDefinition || r.URL != "https://x.com/unsub/:redacted/p" ||
		r.Host != "x.com" || r.Text != "This sense is missing." {
		t.Fatalf("record = %+v", r)
	}
	wantJSONFields(t, r.Details, map[string]any{
		"word": "run", "wordId": "61b2c0e1-a997-4b20-a19f-ed236ff38661", "origin": "wiktionary",
		"explanationLanguage": "en", "definition": "to move quickly on foot", "category": "wrong_language",
	})
	wantJSONFields(t, r.Context, map[string]any{
		"appVersion": "1.4.0", "browser": "Chrome 142", "learningMode": true, "adapter": "x", "articleSource": "auto",
	})
	if len(notifier.sent) != 1 || notifier.sent[0].ID != r.ID {
		t.Fatalf("notifications = %+v, want the stored definition record", notifier.sent)
	}
}

func TestSubmitStoresDefinitionFeedbackWithoutAPage(t *testing.T) {
	word, snapshot, comment := strings.Repeat("词", 100), strings.Repeat("义", 4000), strings.Repeat("好", 2000)
	paddedComment := " " + comment + " "
	for _, tc := range []struct {
		name, details, wantText string
		text                    *string
		wantDetails             map[string]any
	}{
		{
			name: "category without text", details: definitionDetails,
			wantDetails: map[string]any{
				"word": "run", "origin": "ecdict", "explanationLanguage": "zh-Hans", "definition": "跑", "category": "wrong_meaning",
			},
		},
		{
			name:    "text without category at the code point limits",
			details: fmt.Sprintf(`{"word":%q,"definition":%q,"wordId":" \t ","category":" ","origin":"ai","explanationLanguage":"zh-Hans"}`, " "+word+" ", " "+snapshot+" "),
			text:    &paddedComment, wantText: comment,
			wantDetails: map[string]any{"word": word, "definition": snapshot, "origin": "ai", "explanationLanguage": "zh-Hans"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sub := feedback.Submission{Details: json.RawMessage(tc.details), Text: tc.text}
			r := storedDefinition(t, sub, &recordingNotifier{})
			if r.URL != "" || r.Host != "" || r.Text != tc.wantText {
				t.Fatalf("url = %q, host = %q, text length = %d", r.URL, r.Host, len(r.Text))
			}
			wantJSONFields(t, r.Details, tc.wantDetails)
		})
	}
}

func TestSubmitRejectsInvalidDefinitionFeedback(t *testing.T) {
	blank, longText := " \t ", strings.Repeat("好", 2001)
	assertInvalid := func(t *testing.T, sub feedback.Submission) {
		t.Helper()
		store, notifier := &submissionStore{}, &recordingNotifier{}
		sub.Kind = feedback.KindDefinition
		recorded, err := definitionService(store, notifier).Submit(context.Background(), "u1", sub)
		if !errors.Is(err, feedback.ErrInvalid) || recorded || len(store.records) != 0 || len(notifier.sent) != 0 {
			t.Fatalf("recorded = %v, err = %v, records = %d, notifications = %d, want validation rejection",
				recorded, err, len(store.records), len(notifier.sent))
		}
	}
	with := func(old, replacement string) string {
		t.Helper()
		if !strings.Contains(definitionDetails, old) {
			t.Fatalf("fixture lacks %q", old)
		}
		return strings.Replace(definitionDetails, old, replacement, 1)
	}
	for name, details := range map[string]string{
		"missing details":      "",
		"null details":         "null",
		"array details":        "[]",
		"string details":       `"run"`,
		"blank word":           with(`"run"`, `" "`),
		"word over 100":        with(`"run"`, fmt.Sprintf("%q", strings.Repeat("词", 101))),
		"unknown origin":       with(`"ecdict"`, `"local"`),
		"unknown language":     with(`"zh-Hans"`, `"fr"`),
		"blank definition":     with(`"跑"`, `" \t "`),
		"definition over 4000": with(`"跑"`, fmt.Sprintf("%q", strings.Repeat("义", 4001))),
		"unknown category":     with(`"wrong_meaning"`, `"typo"`),
		"null category":        with(`"wrong_meaning"`, `null`),
		"word ID number":       with(`"word":`, `"wordId":123,"word":`),
		"word ID object":       with(`"word":`, `"wordId":{},"word":`),
		"null word ID":         with(`"word":`, `"wordId":null,"word":`),
		"word ID over 36":      with(`"word":`, fmt.Sprintf(`"wordId":%q,"word":`, strings.Repeat("词", 37))),
		"no category or text":  with(`,"category":"wrong_meaning"`, ""),
	} {
		t.Run(name, func(t *testing.T) {
			assertInvalid(t, feedback.Submission{Details: json.RawMessage(details)})
		})
	}
	for name, sub := range map[string]feedback.Submission{
		"blank category and text": {Details: json.RawMessage(with(`"wrong_meaning"`, `" "`)), Text: &blank},
		"text over 2000":          {Details: json.RawMessage(definitionDetails), Text: &longText},
		"malformed context":       {Details: json.RawMessage(definitionDetails), Context: json.RawMessage(`[]`)},
		"invalid scene field":     {Details: json.RawMessage(definitionDetails), Context: json.RawMessage(`{"articleSource":"guess"}`)},
		"unusable URL":            {Details: json.RawMessage(definitionDetails), URL: "chrome://extensions"},
	} {
		t.Run(name, func(t *testing.T) {
			assertInvalid(t, sub)
		})
	}
}

func TestSubmitDefinitionFeedbackOverHTTP(t *testing.T) {
	e := newEnv(t)
	e.wantRecorded(e.submit("u1", definitionBody), true)

	w := e.submit("u1", `{"kind":"definition","details":{"word":"run","origin":"ecdict","explanationLanguage":"zh-Hans","definition":"跑"}}`)
	if w.Code != http.StatusBadRequest || decode[submitResponse](t, w).Message == "" {
		t.Fatalf("status %d body=%s, want 400 with a message", w.Code, w.Body.String())
	}
}

func TestSubmitRejectsDefinitionFeedbackAfterTheDailyLimit(t *testing.T) {
	store := &submissionStore{}
	svc := feedback.NewService(store, &recordingNotifier{}, 1, func() time.Time { return today })
	ctx := context.Background()
	sub := feedback.Submission{Kind: feedback.KindDefinition, Details: json.RawMessage(definitionDetails)}
	if recorded, err := svc.Submit(ctx, "u1", sub); !recorded || err != nil {
		t.Fatalf("first submission: recorded = %v, err = %v", recorded, err)
	}
	if recorded, err := svc.Submit(ctx, "u1", sub); recorded || !errors.Is(err, feedback.ErrDailyLimit) || len(store.records) != 1 {
		t.Fatalf("second submission: recorded = %v, err = %v, records = %d, want daily limit rejection", recorded, err, len(store.records))
	}
}

func TestSubmitDefinitionFeedbackCountsEveryRepeatTowardTheDailyLimit(t *testing.T) {
	e := newEnv(t)
	seed(t, "u1", "text", today, 48)
	e.wantRecorded(e.submit("u1", definitionBody), true)
	e.wantRecorded(e.submit("u1", definitionBody), true)

	w := e.submit("u1", definitionBody)
	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("status %d body=%s, want 429", w.Code, w.Body.String())
	}
	if n := len(rows(t, "u1")); n != 50 {
		t.Fatalf("rows = %d, want 50", n)
	}
}
