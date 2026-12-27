//go:build integration

package main

import (
	"context"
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

func TestBetaWelcomeJobDeliversPendingAtStartup(t *testing.T) {
	requests := make(chan string, 1)
	resend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests <- r.Header.Get("Idempotency-Key")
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
	mailer := adapters.NewWelcomeMailer(db, sender, config.Beta{WelcomeEmailEnabled: true}, "", time.Now)
	startJob(t, func(ctx context.Context) { runBetaWelcome(ctx, mailer) })
	select {
	case key := <-requests:
		if key != "beta-welcome/1" {
			t.Fatalf("provider key = %q", key)
		}
	case <-time.After(time.Second):
		t.Fatal("startup pass did not deliver the pending welcome email")
	}
}
