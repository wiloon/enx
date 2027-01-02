//go:build integration

package email

import (
	"context"
	"errors"
	"net/http"
	"reflect"
	"testing"
	"time"

	"enx-api/config"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

const welcomeTestUser = "welcome-user"

func welcomeTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db := sqlitextest.Open(t)
	if err := db.Create(&sqlitex.User{Id: welcomeTestUser, AuthSubject: "welcome-subject"}).Error; err != nil {
		t.Fatal(err)
	}
	return db
}

func queueTestWelcome(t *testing.T, delivery *WelcomeDelivery, db *gorm.DB, key, to string) {
	t.Helper()
	if err := delivery.QueueBetaWelcome(db, key, welcomeTestUser, BetaWelcome{To: to}); err != nil {
		t.Fatal(err)
	}
}

func TestQueueBetaWelcomePreservesTheOriginalRequest(t *testing.T) {
	resend := newFakeResend(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	db := welcomeTestDB(t)
	delivery := NewWelcomeDelivery(db, NewSenderAt(alertResend, resend.URL), "beta-welcome", time.Now)
	queueTestWelcome(t, delivery, db, "42", "first@example.com")
	queueTestWelcome(t, delivery, db, "42", "second@example.com")

	delivery.DeliverPending(context.Background())
	if len(resend.requests) != 1 {
		t.Fatalf("provider requests = %d, want 1", len(resend.requests))
	}
	if got := resend.bodies[0]["to"]; !reflect.DeepEqual(got, []any{"first@example.com"}) {
		t.Errorf("recipient = %v, want the originally queued address", got)
	}
}

func TestWelcomeDeliveryPassesOnlySendTheirOwnKind(t *testing.T) {
	resend := newFakeResend(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	db := welcomeTestDB(t)
	sender := NewSenderAt(alertResend, resend.URL)
	beta := NewWelcomeDelivery(db, sender, "beta-welcome", time.Now)
	other := NewWelcomeDelivery(db, sender, "other-welcome", time.Now)
	queueTestWelcome(t, beta, db, "42", "beta@example.com")
	queueTestWelcome(t, other, db, "42", "other@example.com")

	for i, kind := range []struct {
		delivery *WelcomeDelivery
		key      string
	}{{beta, "beta-welcome/42"}, {other, "other-welcome/42"}} {
		kind.delivery.DeliverPending(context.Background())
		if got := len(resend.requests); got != i+1 {
			t.Fatalf("provider requests after passing %q = %d, want %d", kind.key, got, i+1)
		}
		if got := resend.requests[i].Header.Get("Idempotency-Key"); got != kind.key {
			t.Errorf("provider key = %q, want %q", got, kind.key)
		}
	}
}

func TestWelcomeDeliveryContinuesAfterAProviderFailure(t *testing.T) {
	db := welcomeTestDB(t)
	now := time.Now()
	failFirst := true
	resend := newFakeResend(t, func(w http.ResponseWriter, _ *http.Request) {
		// Fail the first request regardless of the database's listing order.
		if failFirst {
			failFirst = false
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	delivery := NewWelcomeDelivery(db, NewSenderAt(alertResend, resend.URL), "beta-welcome", func() time.Time { return now })
	queueTestWelcome(t, delivery, db, "41", "one@example.com")
	queueTestWelcome(t, delivery, db, "42", "two@example.com")

	delivery.DeliverPending(context.Background())
	if len(resend.requests) != 2 {
		t.Fatalf("provider requests after one failure = %d, want 2", len(resend.requests))
	}
	now = now.Add(time.Minute)
	delivery.DeliverPending(context.Background())
	if len(resend.requests) != 3 {
		t.Fatalf("provider requests after retry = %d, want 3", len(resend.requests))
	}
	if got, want := resend.requests[2].Header.Get("Idempotency-Key"), resend.requests[0].Header.Get("Idempotency-Key"); got == "" || got != want {
		t.Errorf("retry key = %q, want the failed request's key %q", got, want)
	}
}

func TestWelcomeDeliveryBackfillsAndFreezesTheFirstConfiguredFrom(t *testing.T) {
	ctx := context.Background()
	db := welcomeTestDB(t)
	now := time.Now()
	resend := newFakeResend(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	})
	cfg := config.Resend{APIKey: "re_test"}
	newDelivery := func() *WelcomeDelivery {
		return NewWelcomeDelivery(db, NewSenderAt(cfg, resend.URL), "beta-welcome", func() time.Time { return now })
	}
	unconfigured := newDelivery()
	queueTestWelcome(t, unconfigured, db, "42", "member@example.com")
	if err := unconfigured.Deliver(ctx, "42"); !errors.Is(err, ErrWelcomeMailNotConfigured) || len(resend.requests) != 0 {
		t.Fatalf("unconfigured delivery = %v, requests = %d", err, len(resend.requests))
	}

	cfg.From = "configured@example.com"
	first := newDelivery()
	if err := first.Deliver(ctx, "42"); err == nil {
		t.Fatal("delivery succeeded despite provider rejection")
	}
	now = now.Add(time.Minute)
	cfg.From = "replacement@example.com"
	newDelivery().DeliverPending(ctx)

	if len(resend.requests) != 2 {
		t.Fatalf("provider requests = %d, want 2", len(resend.requests))
	}
	for i, body := range resend.bodies {
		if got := body["from"]; got != "configured@example.com" {
			t.Errorf("request %d from = %q, want the first configured sender", i+1, got)
		}
	}
}
