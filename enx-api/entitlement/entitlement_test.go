package entitlement

import (
	"context"
	"errors"
	"testing"
)

type fakeSource struct {
	subscribed    bool
	topup         int64
	subscribedErr error
	topupErr      error
	topupReads    int
	trial         int64
	trialErr      error
	beta          int64
	betaErr       error
}

func (f *fakeSource) BetaBalance(context.Context, string) (int64, error) {
	return f.beta, f.betaErr
}

func (f *fakeSource) IsActiveSubscriber(context.Context, string) (bool, error) {
	return f.subscribed, f.subscribedErr
}

func (f *fakeSource) TopupBalance(context.Context, string) (int64, error) {
	f.topupReads++
	return f.topup, f.topupErr
}

func (f *fakeSource) TrialBalance(context.Context, string) (int64, error) {
	return f.trial, f.trialErr
}

func TestStatus(t *testing.T) {
	for _, tc := range []struct {
		name string
		src  fakeSource
		want Status
	}{
		{"subscriber with no top-up", fakeSource{subscribed: true}, Status{Subscribed: true, CanUseAI: true}},
		{"subscriber with top-up", fakeSource{subscribed: true, topup: 50}, Status{Subscribed: true, CanUseAI: true}},
		{"top-up only", fakeSource{topup: 50}, Status{CanUseAI: true}},
		{"neither", fakeSource{}, Status{}},
		{"overdrawn top-up and no subscription", fakeSource{topup: -3}, Status{}},
		{"trial only", fakeSource{trial: 100}, Status{CanUseAI: true, TrialOnly: true}},
		{"trial and top-up", fakeSource{trial: 100, topup: 5}, Status{CanUseAI: true}},
		{"trial and subscription", fakeSource{subscribed: true, trial: 100}, Status{Subscribed: true, CanUseAI: true}},
		{"expired or spent trial", fakeSource{trial: 0}, Status{}},
		{"beta only", fakeSource{beta: 20}, Status{CanUseAI: true}},
		{"beta and trial is not trial-only", fakeSource{beta: 20, trial: 5}, Status{CanUseAI: true}},
		{"expired or spent beta", fakeSource{beta: 0}, Status{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := tc.src
			got, err := NewService(&src).Status(context.Background(), "u1")
			if err != nil {
				t.Fatal(err)
			}
			if got != tc.want {
				t.Fatalf("Status = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestStatusSkipsTopupReadForSubscribers(t *testing.T) {
	src := &fakeSource{subscribed: true}
	if _, err := NewService(src).Status(context.Background(), "u1"); err != nil {
		t.Fatal(err)
	}
	if src.topupReads != 0 {
		t.Fatalf("top-up read %d times for a subscriber, want 0", src.topupReads)
	}
}

func TestStatusReturnsSourceErrors(t *testing.T) {
	boom := errors.New("db down")
	for name, src := range map[string]*fakeSource{
		"subscription read fails": {subscribedErr: boom},
		"top-up read fails":       {topupErr: boom},
		"beta read fails":         {betaErr: boom},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := NewService(src).Status(context.Background(), "u1"); !errors.Is(err, boom) {
				t.Fatalf("err = %v, want the source error", err)
			}
		})
	}
}

func TestCanUseAI(t *testing.T) {
	for _, tc := range []struct {
		name string
		src  fakeSource
		want bool
	}{
		{"subscriber", fakeSource{subscribed: true}, true},
		{"top-up only", fakeSource{topup: 5}, true},
		{"neither", fakeSource{}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := tc.src
			got, err := NewService(&src).CanUseAI(context.Background(), "u1")
			if err != nil || got != tc.want {
				t.Fatalf("CanUseAI = %v, %v, want %v", got, err, tc.want)
			}
		})
	}
}

func TestCanUseAIReturnsSourceErrors(t *testing.T) {
	boom := errors.New("db down")
	got, err := NewService(&fakeSource{subscribedErr: boom}).CanUseAI(context.Background(), "u1")
	if !errors.Is(err, boom) || got {
		t.Fatalf("CanUseAI = %v, %v, want false and the source error", got, err)
	}
}
