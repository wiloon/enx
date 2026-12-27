package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"enx-api/beta/adapters"
	"enx-api/config"
	"enx-api/email"
	"enx-api/utils/sqlitex"
	"enx-api/utils/sqlitex/sqlitextest"
)

func TestBetaWelcomeJobStartup(t *testing.T) {
	t.Run("enabled", func(t *testing.T) { checkBetaWelcomeJobStartup(t, true) })
	t.Run("disabled", func(t *testing.T) { checkBetaWelcomeJobStartup(t, false) })
}

func checkBetaWelcomeJobStartup(t *testing.T, enabled bool) {
	t.Helper()
	requests := make(chan string, 1)
	resend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case requests <- r.Header.Get("Idempotency-Key"):
		default:
			t.Error("unexpected extra welcome email request")
		}
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(resend.Close)
	db := sqlitextest.Open(t)
	if err := db.Create(&sqlitex.User{Id: "u1", AuthSubject: "sub_u1"}).Error; err != nil {
		t.Fatal(err)
	}
	sender := email.NewSenderAt(config.Resend{APIKey: "test", From: "test@example.com"}, resend.URL)
	queue := email.NewWelcomeDelivery(db, sender, "beta-welcome", time.Now)
	if err := queue.QueueBetaWelcome(db, "1", "u1", email.BetaWelcome{To: "member@example.com"}); err != nil {
		t.Fatal(err)
	}
	mailer := adapters.NewWelcomeMailer(db, sender, config.Beta{WelcomeEmailEnabled: enabled}, "", time.Now)
	tasks := &backgroundTasks{}
	t.Cleanup(func() {
		if !tasks.wait(time.Second) {
			t.Error("welcome worker failed to stop")
		}
	})
	tasks.startBetaWelcome(t.Context(), mailer)
	if !enabled {
		if running := tasks.stillRunning(); len(running) != 0 {
			t.Fatalf("disabled configuration started workers: %v", running)
		}
		select {
		case key := <-requests:
			t.Fatalf("disabled configuration sent a provider request for %q", key)
		default:
		}
		return
	}
	select {
	case key := <-requests:
		if key != "beta-welcome/1" {
			t.Fatalf("provider key = %q", key)
		}
	case <-time.After(time.Second):
		t.Fatal("startup pass did not deliver the pending welcome email")
	}
}
