package account

import (
	"context"
	"errors"
	"testing"
	"time"
)

// fakeSignInStore is SignInStore in memory, keyed by auth subject.
type fakeSignInStore struct {
	bySubject map[string]User

	readErr          error
	createErr        error
	profileErr       error
	lastLoginErr     error
	winner           *User // Create loses to this user
	createCalls      int
	profileWrites    int
	lastLoginWrites  int
	lastLoginWritten time.Time
}

func newFakeSignInStore(users ...User) *fakeSignInStore {
	s := &fakeSignInStore{bySubject: map[string]User{}}
	for _, u := range users {
		s.bySubject[u.AuthSubject] = u
	}
	return s
}

func (s *fakeSignInStore) GetBySubject(_ context.Context, subject string) (User, bool, error) {
	if s.readErr != nil {
		return User{}, false, s.readErr
	}
	u, ok := s.bySubject[subject]
	return u, ok, nil
}

func (s *fakeSignInStore) Create(_ context.Context, u User) (User, bool, error) {
	s.createCalls++
	if s.createErr != nil {
		return User{}, false, s.createErr
	}
	if s.winner != nil {
		s.bySubject[s.winner.AuthSubject] = *s.winner
		return *s.winner, false, nil
	}
	s.bySubject[u.AuthSubject] = u
	return u, true, nil
}

func (s *fakeSignInStore) UpdateProfile(_ context.Context, userID, email, name, avatarURL string, _ time.Time) error {
	if s.profileErr != nil {
		return s.profileErr
	}
	s.profileWrites++
	for sub, u := range s.bySubject {
		if u.ID == userID {
			u.Email, u.Name, u.AvatarURL = email, name, avatarURL
			s.bySubject[sub] = u
		}
	}
	return nil
}

func (s *fakeSignInStore) UpdateLastLogin(_ context.Context, userID string, at time.Time) error {
	s.lastLoginWrites++
	if s.lastLoginErr != nil {
		return s.lastLoginErr
	}
	s.lastLoginWritten = at
	for sub, u := range s.bySubject {
		if u.ID == userID {
			u.LastLoginTime = at
			s.bySubject[sub] = u
		}
	}
	return nil
}

type reported struct {
	userID string
	err    error
}

var signInNow = time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)

func newSignIn(store SignInStore, interval time.Duration, reports *[]reported) *SignInService {
	return NewSignIn(store, interval, func(userID string, err error) {
		if reports != nil {
			*reports = append(*reports, reported{userID, err})
		}
	}, func() time.Time { return signInNow })
}

func TestSignInProvisionsAnActiveUserAndRepeatsKeepTheID(t *testing.T) {
	store := newFakeSignInStore()
	svc := newSignIn(store, time.Hour, nil)
	ctx := context.Background()

	first, err := svc.SignIn(ctx, "user_a", AuthProfile{Email: "a@example.com", Name: "A"})
	if err != nil || first.ID == "" || first.Status != StatusActive || first.AuthSubject != "user_a" {
		t.Fatalf("first = %+v, %v; want a new active user", first, err)
	}
	again, err := svc.SignIn(ctx, "user_a", AuthProfile{Email: "a@example.com", Name: "A"})
	if err != nil || again.ID != first.ID {
		t.Fatalf("again = %+v, %v; want the same id %s", again, err, first.ID)
	}
	other, err := svc.SignIn(ctx, "user_b", AuthProfile{Email: "a@example.com", Name: "A"})
	if err != nil || other.ID == first.ID {
		t.Fatalf("other = %+v, %v; want a separate id for a shared email", other, err)
	}
}

func TestSignInRefusesAnEmptySubject(t *testing.T) {
	if _, err := newSignIn(newFakeSignInStore(), time.Hour, nil).SignIn(context.Background(), "", AuthProfile{Email: "a@b.com"}); err == nil {
		t.Fatal("want an error for an empty subject")
	}
}

func TestSignInRefusesANewUserWithoutAnEmail(t *testing.T) {
	store := newFakeSignInStore()
	for _, email := range []string{"", "   "} {
		if _, err := newSignIn(store, time.Hour, nil).SignIn(context.Background(), "user_n", AuthProfile{Email: email, Name: "N"}); !errors.Is(err, ErrNoEmail) {
			t.Fatalf("email %q: err = %v, want ErrNoEmail", email, err)
		}
	}
	if store.createCalls != 0 {
		t.Fatalf("%d inserts, want none", store.createCalls)
	}
}

func TestSignInTrimsClaimsAndResolvesTheName(t *testing.T) {
	cases := map[string]struct {
		p        AuthProfile
		wantName string
	}{
		"given name":       {AuthProfile{Email: " x@example.com ", Name: " Xavier ", ImageURL: " https://img/x.png "}, "Xavier"},
		"local part":       {AuthProfile{Email: "derived.name@example.com"}, "derived.name"},
		"no at sign":       {AuthProfile{Email: "no-at-sign"}, "no-at-sign"},
		"no local part":    {AuthProfile{Email: "@example.com"}, "@example.com"},
		"blank name field": {AuthProfile{Email: "b@example.com", Name: "  "}, "b"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			u, err := newSignIn(newFakeSignInStore(), time.Hour, nil).SignIn(context.Background(), "user_t", tc.p)
			if err != nil {
				t.Fatal(err)
			}
			if u.Name != tc.wantName || u.Email != trimmed(tc.p.Email) || u.AvatarURL != trimmed(tc.p.ImageURL) {
				t.Fatalf("user = %+v, want name %q and trimmed email and avatar", u, tc.wantName)
			}
			if !u.CreatedAt.Equal(signInNow) || !u.LastLoginTime.Equal(signInNow) {
				t.Fatalf("times = %v %v, want the clock's now", u.CreatedAt, u.LastLoginTime)
			}
		})
	}
}

func trimmed(s string) string {
	for len(s) > 0 && s[0] == ' ' {
		s = s[1:]
	}
	for len(s) > 0 && s[len(s)-1] == ' ' {
		s = s[:len(s)-1]
	}
	return s
}

func storedUser() User {
	return User{ID: "u1", AuthSubject: "user_s", Email: "old@example.com", Name: "Old", AvatarURL: "https://img/old.png",
		Status: StatusActive, LastLoginTime: signInNow}
}

func TestSignInSyncsChangedNonblankClaimsWhateverTheInterval(t *testing.T) {
	store := newFakeSignInStore(storedUser())
	got, err := newSignIn(store, time.Hour, nil).SignIn(context.Background(), "user_s",
		AuthProfile{Email: " New@Example.com ", Name: "New", ImageURL: "https://img/new.png"})
	if err != nil {
		t.Fatal(err)
	}
	if got.Email != "New@Example.com" || got.Name != "New" || got.AvatarURL != "https://img/new.png" {
		t.Fatalf("returned %+v, want the token's profile", got)
	}
	if stored := store.bySubject["user_s"]; stored.Email != "New@Example.com" || stored.Name != "New" {
		t.Fatalf("stored %+v, want the token's profile", stored)
	}
}

func TestSignInEmptyClaimsKeepTheStoredProfileAndIdenticalValuesWriteNothing(t *testing.T) {
	store := newFakeSignInStore(storedUser())
	svc := newSignIn(store, time.Hour, nil)
	ctx := context.Background()

	got, err := svc.SignIn(ctx, "user_s", AuthProfile{Email: " ", ImageURL: " "})
	if err != nil || got.Email != "old@example.com" || got.Name != "Old" || got.AvatarURL != "https://img/old.png" {
		t.Fatalf("got %+v, %v; want the stored profile", got, err)
	}
	if _, err := svc.SignIn(ctx, "user_s", AuthProfile{Email: " old@example.com ", Name: "Old", ImageURL: "https://img/old.png"}); err != nil {
		t.Fatal(err)
	}
	if store.profileWrites != 0 {
		t.Fatalf("%d profile writes, want none", store.profileWrites)
	}
}

func TestSignInProfileWriteFailureKeepsTheStoredUserAndReportsWithoutValues(t *testing.T) {
	disabled := storedUser()
	disabled.Status = StatusDisabled
	store := newFakeSignInStore(disabled)
	store.profileErr = errors.New("disk full")
	var reports []reported
	svc := newSignIn(store, time.Hour, &reports)

	got, err := svc.SignIn(context.Background(), "user_s", AuthProfile{Email: "secret-new@example.com", Name: "Secret New"})
	if err != nil {
		t.Fatalf("a failed sync failed the sign-in: %v", err)
	}
	if got.ID != "u1" || got.Email != "old@example.com" || got.Name != "Old" || got.Status != StatusDisabled {
		t.Fatalf("returned %+v, want the stored, disabled user", got)
	}
	if len(reports) != 1 || reports[0].userID != "u1" || !errors.Is(reports[0].err, store.profileErr) {
		t.Fatalf("reports = %+v, want one with the user id and the write error", reports)
	}

	store.profileErr = nil
	got, err = svc.SignIn(context.Background(), "user_s", AuthProfile{Email: "secret-new@example.com", Name: "Secret New"})
	if err != nil || got.Email != "secret-new@example.com" || got.Name != "Secret New" {
		t.Fatalf("retry returned %+v, %v; want the new profile persisted", got, err)
	}
}

func TestSignInLastLoginIsWrittenOnlyOnceTheIntervalHasPassed(t *testing.T) {
	cases := map[string]struct {
		age       time.Duration
		wantWrite bool
	}{
		"older than the interval": {2 * time.Hour, true},
		"exactly the interval":    {time.Hour, true},
		"within the interval":     {time.Minute, false},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			u := storedUser()
			u.LastLoginTime = signInNow.Add(-tc.age)
			store := newFakeSignInStore(u)
			got, err := newSignIn(store, time.Hour, nil).SignIn(context.Background(), "user_s", AuthProfile{})
			if err != nil {
				t.Fatal(err)
			}
			if (store.lastLoginWrites == 1) != tc.wantWrite {
				t.Fatalf("%d last-login writes, want write=%v", store.lastLoginWrites, tc.wantWrite)
			}
			if tc.wantWrite && !got.LastLoginTime.Equal(signInNow) {
				t.Fatalf("returned last login %v, want %v", got.LastLoginTime, signInNow)
			}
		})
	}
}

func TestSignInFailedLastLoginWriteIsBestEffort(t *testing.T) {
	u := storedUser()
	u.LastLoginTime = signInNow.Add(-2 * time.Hour)
	store := newFakeSignInStore(u)
	store.lastLoginErr = errors.New("busy")

	got, err := newSignIn(store, time.Hour, nil).SignIn(context.Background(), "user_s", AuthProfile{})
	if err != nil || got.ID != "u1" {
		t.Fatalf("got %+v, %v; want the user and no error", got, err)
	}
	if !got.LastLoginTime.Equal(u.LastLoginTime) {
		t.Fatalf("last login %v, want the stored %v", got.LastLoginTime, u.LastLoginTime)
	}
}

func TestSignInTreatsAnInitialReadErrorAsAMissingRow(t *testing.T) {
	store := newFakeSignInStore()
	store.readErr = errors.New("read down")
	svc := newSignIn(store, time.Hour, nil)

	u, err := svc.SignIn(context.Background(), "user_r", AuthProfile{Email: "r@example.com"})
	if err != nil || u.ID == "" || store.createCalls != 1 {
		t.Fatalf("got %+v, %v after %d inserts; want an insert attempt that returns the user", u, err, store.createCalls)
	}

	store.createCalls = 0
	existing := storedUser()
	store.winner = &existing
	got, err := svc.SignIn(context.Background(), "user_s", AuthProfile{Email: "r@example.com"})
	if err != nil || got.ID != "u1" {
		t.Fatalf("got %+v, %v; want the winning existing user", got, err)
	}

	store.winner = nil
	store.createCalls = 0
	if _, err := svc.SignIn(context.Background(), "user_s", AuthProfile{Email: " "}); !errors.Is(err, ErrNoEmail) || store.createCalls != 0 {
		t.Fatalf("err = %v after %d inserts; want ErrNoEmail without an insert", err, store.createCalls)
	}
}

func TestSignInPropagatesInsertErrors(t *testing.T) {
	store := newFakeSignInStore()
	store.createErr = errors.New("insert failed")
	if _, err := newSignIn(store, time.Hour, nil).SignIn(context.Background(), "user_i", AuthProfile{Email: "i@example.com"}); !errors.Is(err, store.createErr) {
		t.Fatalf("err = %v, want %v", err, store.createErr)
	}
}

func TestSignInLostInsertAppliesTheExistingUserRules(t *testing.T) {
	winner := storedUser()
	winner.Status = StatusDisabled
	winner.LastLoginTime = signInNow.Add(-2 * time.Hour)
	store := newFakeSignInStore()
	store.winner = &winner

	got, err := newSignIn(store, time.Hour, nil).SignIn(context.Background(), "user_s", AuthProfile{Email: "token@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != "u1" || got.Status != StatusDisabled || got.Email != "token@example.com" {
		t.Fatalf("got %+v, want the disabled winner with the synced email", got)
	}
	if store.lastLoginWrites != 1 {
		t.Fatalf("%d last-login writes, want the stale winner's refreshed", store.lastLoginWrites)
	}
}

func int64Ptr(v int64) *int64 { return &v }

func TestSignInTokenRevocationEnforcedBeforeWrites(t *testing.T) {
	const cutoff int64 = 1700000100
	cases := map[string]struct {
		cutoff     *int64
		issuedAt   *int64
		wantRevoke bool
	}{
		"before cutoff":         {int64Ptr(cutoff), int64Ptr(cutoff - 1), true},
		"equal to cutoff":       {int64Ptr(cutoff), int64Ptr(cutoff), true},
		"missing with cutoff":   {int64Ptr(cutoff), nil, true},
		"after cutoff":          {int64Ptr(cutoff), int64Ptr(cutoff + 1), false},
		"missing without cutoff": {nil, nil, false},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			u := storedUser()
			u.LastLoginTime = signInNow.Add(-2 * time.Hour)
			u.TokensRevokedAt = tc.cutoff
			store := newFakeSignInStore(u)
			weChatCalls := 0
			svc := newSignIn(store, time.Hour, nil)
			svc.WithTokenRevocation()
			svc.WithWeChatTrialIdentity(NewEmailHMAC("test-key"), func(context.Context, string, string) error {
				weChatCalls++
				return nil
			})

			got, err := svc.SignIn(context.Background(), "user_s", AuthProfile{
				Email:         "new@example.com",
				Name:          "New",
				ImageURL:      "https://img/new.png",
				WeChatUnionID: "oWeChat_RevokeTest1",
				TokenIssuedAt: tc.issuedAt,
			})
			if tc.wantRevoke {
				if !errors.Is(err, ErrTokenRevoked) || got != (User{}) {
					t.Fatalf("got %+v, %v; want zero user and ErrTokenRevoked", got, err)
				}
				if store.profileWrites != 0 || store.lastLoginWrites != 0 || weChatCalls != 0 {
					t.Fatalf("writes on revoked token: profile=%d lastLogin=%d wechat=%d; want all 0",
						store.profileWrites, store.lastLoginWrites, weChatCalls)
				}
				return
			}
			if err != nil || got.ID != "u1" {
				t.Fatalf("got %+v, %v; want allowed user u1", got, err)
			}
			if store.profileWrites != 1 || store.lastLoginWrites != 1 || weChatCalls != 1 {
				t.Fatalf("writes on valid token: profile=%d lastLogin=%d wechat=%d; want 1 each",
					store.profileWrites, store.lastLoginWrites, weChatCalls)
			}
		})
	}
}

func TestSignInTokenRevocationDeniesLookupFailureWithoutWrites(t *testing.T) {
	store := newFakeSignInStore()
	store.readErr = errors.New("sqlite busy")
	weChatCalls := 0
	svc := newSignIn(store, time.Hour, nil)
	svc.WithOptionalEmail()
	svc.WithTokenRevocation()
	svc.WithWeChatTrialIdentity(NewEmailHMAC("test-key"), func(context.Context, string, string) error {
		weChatCalls++
		return nil
	})

	got, err := svc.SignIn(context.Background(), "user_fail", AuthProfile{
		Email:         "a@example.com",
		WeChatUnionID: "oWeChat_RevokeTest2",
		TokenIssuedAt: int64Ptr(1700000200),
	})
	if !errors.Is(err, store.readErr) || got != (User{}) {
		t.Fatalf("got %+v, %v; want zero user and read error", got, err)
	}
	if store.createCalls != 0 || store.profileWrites != 0 || store.lastLoginWrites != 0 || weChatCalls != 0 {
		t.Fatalf("writes after lookup failure: create=%d profile=%d lastLogin=%d wechat=%d; want all 0",
			store.createCalls, store.profileWrites, store.lastLoginWrites, weChatCalls)
	}
}

func TestSignInTokenRevocationEnforcedOnLostInsertWinner(t *testing.T) {
	const cutoff int64 = 1700000100
	for _, tc := range []struct {
		name       string
		issuedAt   *int64
		wantRevoke bool
	}{
		{"equal to cutoff", int64Ptr(cutoff), true},
		{"missing iat", nil, true},
		{"after cutoff", int64Ptr(cutoff + 1), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			winner := storedUser()
			winner.LastLoginTime = signInNow.Add(-2 * time.Hour)
			winner.TokensRevokedAt = int64Ptr(cutoff)
			store := newFakeSignInStore()
			store.winner = &winner
			weChatCalls := 0
			svc := newSignIn(store, time.Hour, nil)
			svc.WithOptionalEmail()
			svc.WithTokenRevocation()
			svc.WithWeChatTrialIdentity(NewEmailHMAC("test-key"), func(context.Context, string, string) error {
				weChatCalls++
				return nil
			})

			got, err := svc.SignIn(context.Background(), "user_s", AuthProfile{
				Email:         "updated@example.com",
				WeChatUnionID: "oWeChat_RevokeTest3",
				TokenIssuedAt: tc.issuedAt,
			})
			if tc.wantRevoke {
				if !errors.Is(err, ErrTokenRevoked) || got != (User{}) {
					t.Fatalf("got %+v, %v; want zero user and ErrTokenRevoked", got, err)
				}
				if store.profileWrites != 0 || store.lastLoginWrites != 0 || weChatCalls != 0 {
					t.Fatalf("writes on revoked winner: profile=%d lastLogin=%d wechat=%d; want all 0",
						store.profileWrites, store.lastLoginWrites, weChatCalls)
				}
				return
			}
			if err != nil || got.ID != "u1" || got.Email != "updated@example.com" {
				t.Fatalf("got %+v, %v; want updated winner", got, err)
			}
			if store.profileWrites != 1 || store.lastLoginWrites != 1 || weChatCalls != 1 {
				t.Fatalf("writes on allowed winner: profile=%d lastLogin=%d wechat=%d; want 1 each",
					store.profileWrites, store.lastLoginWrites, weChatCalls)
			}
		})
	}
}

func TestSignInWithoutTokenRevocationKeepsClerkPath(t *testing.T) {
	u := storedUser()
	u.TokensRevokedAt = int64Ptr(1700000100)
	store := newFakeSignInStore(u)
	got, err := newSignIn(store, time.Hour, nil).SignIn(context.Background(), "user_s", AuthProfile{
		Email:         "clerk@example.com",
		TokenIssuedAt: int64Ptr(1700000000),
	})
	if err != nil || got.ID != "u1" || got.Email != "clerk@example.com" {
		t.Fatalf("got %+v, %v; want Clerk path unaffected by cutoff", got, err)
	}
}
