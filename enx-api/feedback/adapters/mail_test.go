package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"enx-api/config"
	"enx-api/email"
	"enx-api/feedback"
	"enx-api/platform/logger"
	sqlitextest "enx-api/schema/schematest"
)

type fakeResend struct {
	*httptest.Server
	bodies []map[string]any
	// status and reply are what every request is answered with.
	status int
	reply  string
}

func newFakeResend(t *testing.T) *fakeResend {
	t.Helper()
	f := &fakeResend{status: http.StatusOK}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode request body: %v", err)
		}
		f.bodies = append(f.bodies, body)
		w.WriteHeader(f.status)
		_, _ = w.Write([]byte(f.reply))
	}))
	t.Cleanup(f.Close)
	return f
}

func mailTo(resend *fakeResend) Mail {
	cfg := config.Resend{APIKey: "re_test", From: "Catglish <no-reply@catglish.com>", AdminTo: "admin@example.com"}
	return Mail{Sender: email.NewSenderAt(cfg, resend.URL)}
}

func record(kind feedback.Kind) feedback.Record {
	return feedback.Record{
		ID: "fb_1", UserID: "user_1", Kind: kind, URL: "https://x.com/a", Host: "x.com", Text: "the words <b>",
		Context:   json.RawMessage(`{"adapter":"x","extVersion":"1.2.3"}`),
		Details:   json.RawMessage(`{"reason":"no-words"}`),
		Status:    feedback.StatusNew,
		CreatedAt: time.Date(2026, 11, 5, 8, 30, 0, 0, time.UTC),
	}
}

func onlyBody(t *testing.T, resend *fakeResend) map[string]any {
	t.Helper()
	if len(resend.bodies) != 1 {
		t.Fatalf("Resend got %d requests, want 1", len(resend.bodies))
	}
	body := resend.bodies[0]
	if to, _ := body["to"].([]any); len(to) != 1 || to[0] != "admin@example.com" {
		t.Errorf("to = %v, want [admin@example.com]", body["to"])
	}
	return body
}

func TestMailEmailsTheAdminAboutTextAndDefinitionFeedback(t *testing.T) {
	for _, kind := range []feedback.Kind{feedback.KindText, feedback.KindDefinition} {
		t.Run(string(kind), func(t *testing.T) {
			resend := newFakeResend(t)

			if err := mailTo(resend).NotifyNewFeedback(record(kind)); err != nil {
				t.Fatalf("NotifyNewFeedback = %v, want nil", err)
			}
			body := onlyBody(t, resend)
			if want := "Catglish feedback: " + string(kind) + " (x.com)"; body["subject"] != want {
				t.Errorf("subject = %v, want %q", body["subject"], want)
			}
			htmlBody, _ := body["html"].(string)
			for _, want := range []string{
				string(kind), "the words &lt;b&gt;", "https://x.com/a", "user_1", "fb_1",
				"2026-11-05T08:30:00Z", "&#34;extVersion&#34;: &#34;1.2.3&#34;", "&#34;reason&#34;: &#34;no-words&#34;",
			} {
				if !strings.Contains(htmlBody, want) {
					t.Errorf("html %q lacks %q", htmlBody, want)
				}
			}
		})
	}
}

func TestMailEmailsThePageReportAsBefore(t *testing.T) {
	resend := newFakeResend(t)

	if err := mailTo(resend).NotifyNewFeedback(record(feedback.KindPageReport)); err != nil {
		t.Fatalf("NotifyNewFeedback = %v, want nil", err)
	}
	if body := onlyBody(t, resend); body["subject"] != "Catglish page report: x.com (no-words)" {
		t.Errorf("subject = %v, want the page report subject", body["subject"])
	}
}

func TestMailSendsNothingForAnArticleChoice(t *testing.T) {
	resend := newFakeResend(t)

	if err := mailTo(resend).NotifyNewFeedback(record(feedback.KindArticleChoice)); err != nil {
		t.Fatalf("NotifyNewFeedback = %v, want nil", err)
	}
	if len(resend.bodies) != 0 {
		t.Errorf("Resend got %d requests, want none", len(resend.bodies))
	}
}

const replyAddress = "reader@example.org"

// emails is a lookup that knows only user_1, under address.
func emails(address string) func(context.Context, string) (string, error) {
	return func(_ context.Context, userID string) (string, error) {
		if userID != "user_1" {
			return "", nil
		}
		return address, nil
	}
}

func failingLookup(context.Context, string) (string, error) {
	return "", errors.New("database is locked")
}

// logSink collects everything logged for the rest of the test.
func logSink(t *testing.T) func() string {
	t.Helper()
	core, logs := observer.New(zap.DebugLevel)
	t.Cleanup(logger.Swap(zap.New(core).Sugar()))
	return func() string {
		var out strings.Builder
		for _, e := range logs.All() {
			fmt.Fprintf(&out, "%s %v\n", e.Message, e.ContextMap())
		}
		return out.String()
	}
}

var emailedKinds = []feedback.Kind{feedback.KindText, feedback.KindPageReport, feedback.KindDefinition}

func TestMailRepliesToTheSubmittingUser(t *testing.T) {
	for _, kind := range emailedKinds {
		t.Run(string(kind), func(t *testing.T) {
			resend := newFakeResend(t)
			mail := mailTo(resend)
			mail.Email = emails("  " + replyAddress + "\n")

			if err := mail.NotifyNewFeedback(record(kind)); err != nil {
				t.Fatalf("NotifyNewFeedback = %v, want nil", err)
			}
			body := onlyBody(t, resend)
			if body["from"] != "Catglish <no-reply@catglish.com>" {
				t.Errorf("from = %v, want the system sender", body["from"])
			}
			if body["reply_to"] != replyAddress {
				t.Errorf("reply_to = %#v, want %q", body["reply_to"], replyAddress)
			}
			htmlBody, _ := body["html"].(string)
			want := "<li><strong>User ID:</strong> user_1</li><li><strong>Email:</strong> " + replyAddress + "</li>"
			if !strings.Contains(htmlBody, want) {
				t.Errorf("html %q lacks %q", htmlBody, want)
			}
		})
	}
}

func TestMailEscapesTheUserIDAndEmail(t *testing.T) {
	for _, kind := range emailedKinds {
		t.Run(string(kind), func(t *testing.T) {
			resend := newFakeResend(t)
			mail := mailTo(resend)
			mail.Email = func(context.Context, string) (string, error) { return "a<b>@example.org", nil }
			r := record(kind)
			r.UserID = "user<1>"

			if err := mail.NotifyNewFeedback(r); err != nil {
				t.Fatalf("NotifyNewFeedback = %v, want nil", err)
			}
			htmlBody, _ := onlyBody(t, resend)["html"].(string)
			want := "<li><strong>User ID:</strong> user&lt;1&gt;</li><li><strong>Email:</strong> a&lt;b&gt;@example.org</li>"
			if !strings.Contains(htmlBody, want) {
				t.Errorf("html %q lacks %q", htmlBody, want)
			}
		})
	}
}

func TestMailSendsWithoutReplyToWhenTheEmailIsUnknown(t *testing.T) {
	lookups := map[string]func(context.Context, string) (string, error){
		"missing user":          emails(replyAddress),
		"whitespace-only email": func(context.Context, string) (string, error) { return " \t\n", nil },
		"no lookup":             nil,
	}
	for name, lookup := range lookups {
		for _, kind := range emailedKinds {
			t.Run(name+"/"+string(kind), func(t *testing.T) {
				resend := newFakeResend(t)
				mail := mailTo(resend)
				mail.Email = lookup
				r := record(kind)
				r.UserID = "user_gone"

				if err := mail.NotifyNewFeedback(r); err != nil {
					t.Fatalf("NotifyNewFeedback = %v, want nil", err)
				}
				assertUnknownEmail(t, onlyBody(t, resend), "user_gone")
			})
		}
	}
}

func assertUnknownEmail(t *testing.T, body map[string]any, userID string) {
	t.Helper()
	if v, ok := body["reply_to"]; ok {
		t.Errorf("reply_to = %#v, want the key omitted", v)
	}
	htmlBody, _ := body["html"].(string)
	want := "<li><strong>User ID:</strong> " + userID + "</li><li><strong>Email:</strong> unknown</li>"
	if !strings.Contains(htmlBody, want) {
		t.Errorf("html %q lacks %q", htmlBody, want)
	}
}

func TestMailLogsALookupFailureAndStillSends(t *testing.T) {
	resend := newFakeResend(t)
	logged := logSink(t)
	mail := mailTo(resend)
	mail.Email = failingLookup

	if err := mail.NotifyNewFeedback(record(feedback.KindText)); err != nil {
		t.Fatalf("NotifyNewFeedback = %v, want nil", err)
	}
	assertUnknownEmail(t, onlyBody(t, resend), "user_1")
	for _, want := range []string{"user_1", "database is locked"} {
		if !strings.Contains(logged(), want) {
			t.Errorf("log %q lacks %q", logged(), want)
		}
	}
}

func TestMailBoundsTheEmailLookup(t *testing.T) {
	resend := newFakeResend(t)
	mail := mailTo(resend)
	var deadline time.Time
	var bounded bool
	mail.Email = func(ctx context.Context, _ string) (string, error) {
		deadline, bounded = ctx.Deadline()
		return replyAddress, nil
	}

	if err := mail.NotifyNewFeedback(record(feedback.KindText)); err != nil {
		t.Fatalf("NotifyNewFeedback = %v, want nil", err)
	}
	if !bounded || time.Until(deadline) > 5*time.Second {
		t.Errorf("lookup deadline = %v (set: %v), want a short one", deadline, bounded)
	}
}

func TestMailKeepsTheReplyAddressOutOfTheLogs(t *testing.T) {
	t.Run("sent", func(t *testing.T) {
		resend := newFakeResend(t)
		logged := logSink(t)
		mail := mailTo(resend)
		mail.Email = emails(replyAddress)

		if err := mail.NotifyNewFeedback(record(feedback.KindText)); err != nil {
			t.Fatalf("NotifyNewFeedback = %v, want nil", err)
		}
		if body := onlyBody(t, resend); body["reply_to"] != replyAddress {
			t.Errorf("reply_to = %#v, want %q", body["reply_to"], replyAddress)
		}
		if !strings.Contains(logged(), "status 200") || strings.Contains(logged(), replyAddress) {
			t.Errorf("log %q, want the send logged without the reply address", logged())
		}
	})

	t.Run("rejected", func(t *testing.T) {
		resend := newFakeResend(t)
		resend.status = http.StatusUnprocessableEntity
		resend.reply = `{"message":"invalid reply_to ` + replyAddress + `"}`
		logged := logSink(t)
		mail := mailTo(resend)
		mail.Email = emails(replyAddress)
		service := feedback.NewService(NewTable(sqlitextest.Open(t)), mail, 10, time.Now)

		submitText(t, service)
		if body := onlyBody(t, resend); body["reply_to"] != replyAddress {
			t.Errorf("reply_to = %#v, want %q", body["reply_to"], replyAddress)
		}
		if !strings.Contains(logged(), "422") || strings.Contains(logged(), replyAddress) {
			t.Errorf("log %q, want the 422 status without the reply address", logged())
		}
	})
}

// submitText sends one valid text submission by user_1 and requires it to
// be recorded.
func submitText(t *testing.T, service *feedback.Service) {
	t.Helper()
	text := "the page is blank"
	recorded, err := service.Submit(context.Background(), "user_1", feedback.Submission{
		Kind: feedback.KindText, Text: &text,
		Context: json.RawMessage(`{"appVersion":"1.2.3","browser":"Chrome 142"}`),
	})
	if err != nil || !recorded {
		t.Fatalf("Submit = %v, %v, want recorded", recorded, err)
	}
}

func TestSubmitRecordsTextFeedbackWhateverTheNotificationDoes(t *testing.T) {
	cases := map[string]struct {
		lookup  func(context.Context, string) (string, error)
		status  int
		replyTo any
	}{
		"lookup failure": {lookup: failingLookup, status: http.StatusOK},
		"Resend failure": {lookup: emails(replyAddress), status: http.StatusInternalServerError, replyTo: replyAddress},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			resend := newFakeResend(t)
			resend.status = tc.status
			mail := mailTo(resend)
			mail.Email = tc.lookup
			table := NewTable(sqlitextest.Open(t))

			submitText(t, feedback.NewService(table, mail, 10, time.Now))

			body := onlyBody(t, resend)
			if body["reply_to"] != tc.replyTo {
				t.Errorf("reply_to = %#v, want %#v", body["reply_to"], tc.replyTo)
			}
			shown := "unknown"
			if tc.replyTo != nil {
				shown = replyAddress
			}
			htmlBody, _ := body["html"].(string)
			if want := "<strong>Email:</strong> " + shown + "<"; !strings.Contains(htmlBody, want) {
				t.Errorf("html %q lacks %q", htmlBody, want)
			}
			records, err := table.List(context.Background(), feedback.ListQuery{Limit: 10})
			if err != nil {
				t.Fatalf("List = %v", err)
			}
			if len(records) != 1 || records[0].UserID != "user_1" || records[0].Text != "the page is blank" {
				t.Errorf("records = %+v, want the submitted one", records)
			}
		})
	}
}
