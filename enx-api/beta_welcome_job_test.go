package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"enx-api/config"
	"enx-api/email"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"
)

func TestBetaWelcomeJobStartup(t *testing.T) {
	cfg := config.Config{Beta: config.Beta{WelcomeEmailEnabled: true}}
	checkWelcomeJobStartup(t, &cfg, "beta-welcome/1")
}

func TestAccountWelcomeJobStartup(t *testing.T) {
	cfg := config.Config{Account: config.Account{WelcomeEmailEnabled: true}}
	checkWelcomeJobStartup(t, &cfg, "account-welcome/u1")
}

func TestWelcomeJobsDisabled(t *testing.T) {
	checkWelcomeJobStartup(t, &config.Config{}, "")
}

func checkWelcomeJobStartup(t *testing.T, cfg *config.Config, wantKey string) {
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
	account := email.NewAccountWelcome(db, sender, "https://setup.example", time.Now)
	if _, err := account.NewUser(t.Context(), db, "u1", "member@example.com"); err != nil {
		t.Fatal(err)
	}
	tasks := &backgroundTasks{}
	t.Cleanup(func() {
		if !tasks.wait(time.Second) {
			t.Error("welcome worker failed to stop")
		}
	})
	tasks.startWelcomeDeliveries(t.Context(), db, cfg, sender)
	running := tasks.stillRunning()
	if wantKey == "" {
		if len(running) != 0 {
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
		if key != wantKey || len(running) != 1 {
			t.Fatalf("provider key = %q, want %q with one running worker, got %v", key, wantKey, running)
		}
	case <-time.After(time.Second):
		t.Fatal("startup pass did not deliver the pending welcome email")
	}
}
