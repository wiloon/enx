package adapters

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"log"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/account"
	platformsqlitex "enx-api/platform/sqlitex"
	"enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

var base = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func signInService(db *gorm.DB, hook NewUserHook, interval time.Duration) *account.SignInService {
	return account.NewSignIn(NewUsers(db, hook), interval, nil, time.Now)
}

func countUsers(t *testing.T, db *gorm.DB) int64 {
	t.Helper()
	var n int64
	if err := db.Raw(`SELECT count(*) FROM users`).Scan(&n).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

type recordingHook struct {
	mu      sync.Mutex
	userIDs []string
	emails  []string
	err     error
}

func (h *recordingHook) NewUser(_ context.Context, _ *gorm.DB, userID, email string) (func(), error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.userIDs = append(h.userIDs, userID)
	h.emails = append(h.emails, email)
	return nil, h.err
}

func TestUsersGetMapsEveryFieldAndDistinguishesMissingFromError(t *testing.T) {
	db := sqlitextest.Open(t)
	created, login := base, base.Add(time.Hour)
	method := "wechat"
	if err := db.Create(&schema.User{Id: "u1", AuthSubject: "user_1", Name: "Ann", Email: "ann@example.com", Status: "disabled",
		AvatarUrl: "https://img/ann.png", CreatedAt: created, LastLoginTime: login, RegistrationMethod: &method}).Error; err != nil {
		t.Fatal(err)
	}
	users := NewUsers(db, nil)

	got, ok, err := users.Get(context.Background(), "u1")
	if err != nil || !ok {
		t.Fatalf("Get = %+v, %v, %v", got, ok, err)
	}
	want := account.User{ID: "u1", AuthSubject: "user_1", Name: "Ann", Email: "ann@example.com", Status: account.StatusDisabled,
		AvatarURL: "https://img/ann.png", CreatedAt: created, LastLoginTime: login, RegistrationMethod: "wechat"}
	if got.ID != want.ID || got.AuthSubject != want.AuthSubject || got.Name != want.Name || got.Email != want.Email ||
		got.Status != want.Status || got.AvatarURL != want.AvatarURL || got.RegistrationMethod != want.RegistrationMethod ||
		!got.CreatedAt.Equal(created) || !got.LastLoginTime.Equal(login) {
		t.Fatalf("Get = %+v, want %+v", got, want)
	}

	if u, ok, err := users.Get(context.Background(), "nobody"); ok || err != nil || u != (account.User{}) {
		t.Fatalf("missing row = %+v, %v, %v; want zero user, false, nil", u, ok, err)
	}

	if err := db.Exec(`DROP TABLE users`).Error; err != nil {
		t.Fatal(err)
	}
	if u, ok, err := users.Get(context.Background(), "u1"); ok || err == nil || u != (account.User{}) {
		t.Fatalf("database error = %+v, %v, %v; want zero user, false, an error", u, ok, err)
	}
}

// ADR-015 2026-10-20 note §4: users.email is not unique.
func TestUsersGetByEmailReturnsEveryMatchInCreatedAtThenIDOrder(t *testing.T) {
	db := sqlitextest.Open(t)
	for _, u := range []schema.User{
		{Id: "b-newer", Email: "shared@example.com", CreatedAt: base.Add(time.Hour)},
		{Id: "c-older", Email: "shared@example.com", CreatedAt: base},
		{Id: "a-older", Email: "shared@example.com", CreatedAt: base},
		{Id: "other", Email: "other@example.com", CreatedAt: base},
	} {
		u.AuthSubject = "clerk_" + u.Id
		if err := db.Create(&u).Error; err != nil {
			t.Fatal(err)
		}
	}
	users := NewUsers(db, nil)

	got, err := users.GetByEmail(context.Background(), "shared@example.com")
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, u := range got {
		ids = append(ids, u.ID)
	}
	if strings.Join(ids, ",") != "a-older,c-older,b-newer" {
		t.Fatalf("ids = %v, want [a-older c-older b-newer]", ids)
	}

	none, err := users.GetByEmail(context.Background(), "nobody@example.com")
	if err != nil || len(none) != 0 {
		t.Fatalf("got %v, %v; want no users and no error", none, err)
	}

	if err := db.Exec(`DROP TABLE users`).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := users.GetByEmail(context.Background(), "shared@example.com"); err == nil {
		t.Fatal("want the query error")
	}
}

func TestSignInProvisionsOnceAndTheHookFiresOnlyOnCreate(t *testing.T) {
	db := sqlitextest.Open(t)
	hook := &recordingHook{}
	svc := signInService(db, hook, time.Hour)
	ctx := context.Background()

	first, err := svc.SignIn(ctx, "user_hook", account.AuthProfile{Email: "  Trim.Me@Example.com\t", Name: "H", ImageURL: "https://img/h.png"})
	if err != nil || first.Status != account.StatusActive {
		t.Fatalf("first = %+v, %v", first, err)
	}
	again, err := svc.SignIn(ctx, "user_hook", account.AuthProfile{Email: "Trim.Me@Example.com", Name: "H"})
	if err != nil || again.ID != first.ID {
		t.Fatalf("again = %+v, %v; want %s", again, err, first.ID)
	}

	if len(hook.userIDs) != 1 || hook.userIDs[0] != first.ID || hook.emails[0] != "Trim.Me@Example.com" {
		t.Fatalf("hook calls = %v %v, want one for %s with the trimmed email", hook.userIDs, hook.emails, first.ID)
	}
	stored, ok, err := NewUsers(db, nil).Get(ctx, first.ID)
	if err != nil || !ok || stored.Email != "Trim.Me@Example.com" || stored.AvatarURL != "https://img/h.png" || stored.CreatedAt.IsZero() {
		t.Fatalf("stored = %+v, %v, %v", stored, ok, err)
	}
}

func TestSignInKeepsOneRowPerSubjectEvenWhenUsersShareAnEmail(t *testing.T) {
	db := sqlitextest.Open(t)
	svc := signInService(db, nil, time.Hour)
	ctx := context.Background()
	old, err := svc.SignIn(ctx, "user_old", account.AuthProfile{Email: "dup@example.com", Name: "Old"})
	if err != nil {
		t.Fatal(err)
	}
	fresh, err := svc.SignIn(ctx, "user_new", account.AuthProfile{Email: "dup@example.com", Name: "Fresh"})
	if err != nil || fresh.ID == old.ID {
		t.Fatalf("fresh = %+v, %v; want a separate user", fresh, err)
	}
	if kept, _, _ := NewUsers(db, nil).Get(ctx, old.ID); kept.AuthSubject != "user_old" || kept.Name != "Old" {
		t.Fatalf("old row = %+v, want it untouched", kept)
	}
}

func TestSignInWithoutAnEmailStoresNothingAndSkipsTheHook(t *testing.T) {
	db := sqlitextest.Open(t)
	hook := &recordingHook{}
	svc := signInService(db, hook, time.Hour)

	if _, err := svc.SignIn(context.Background(), "user_noemail", account.AuthProfile{Email: "  ", Name: "N"}); !errors.Is(err, account.ErrNoEmail) {
		t.Fatalf("err = %v, want ErrNoEmail", err)
	}
	if n := countUsers(t, db); n != 0 || len(hook.userIDs) != 0 {
		t.Fatalf("%d users and %d hook calls, want none", n, len(hook.userIDs))
	}
}

func TestSignInProfileSyncAndLastLoginReachTheRow(t *testing.T) {
	db := sqlitextest.Open(t)
	svc := signInService(db, nil, time.Nanosecond)
	ctx := context.Background()
	u, err := svc.SignIn(ctx, "user_sync", account.AuthProfile{Email: "old@example.com", Name: "Old", ImageURL: "https://img/old.png"})
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(2 * time.Millisecond)

	if _, err := svc.SignIn(ctx, "user_sync", account.AuthProfile{Email: " New@Example.com ", Name: "New", ImageURL: "https://img/new.png"}); err != nil {
		t.Fatal(err)
	}
	stored, _, _ := NewUsers(db, nil).Get(ctx, u.ID)
	if stored.Email != "New@Example.com" || stored.Name != "New" || stored.AvatarURL != "https://img/new.png" {
		t.Fatalf("stored = %+v, want the token's profile", stored)
	}
	if !stored.LastLoginTime.After(u.LastLoginTime) {
		t.Fatalf("last login %v did not advance past %v", stored.LastLoginTime, u.LastLoginTime)
	}
}

// A failed sync write is reported and retried on the next request; the user
// still gets in with the stored profile, and a disabled account stays
// disabled. The SQL log shows the failed update without the claim values.
func TestSignInSyncWriteFailureIsLoggedWithoutProfileValues(t *testing.T) {
	db := sqlitextest.Open(t)
	if err := db.Create(&schema.User{Id: "u1", AuthSubject: "user_fail", Name: "Stored", Email: "stored@example.com", Status: "disabled",
		CreatedAt: base, LastLoginTime: time.Now()}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE TRIGGER refuse_profile BEFORE UPDATE OF email ON users BEGIN SELECT RAISE(ABORT, 'disk full'); END`).Error; err != nil {
		t.Fatal(err)
	}
	var sqlLog bytes.Buffer
	logged := db.Session(&gorm.Session{Logger: gormlogger.New(log.New(&sqlLog, "", 0), gormlogger.Config{LogLevel: platformsqlitex.SQLLogLevel("warn")})})
	var reports []error
	svc := account.NewSignIn(NewUsers(logged, nil), time.Hour, func(userID string, err error) {
		if userID != "u1" {
			t.Errorf("reported user %q, want u1", userID)
		}
		reports = append(reports, err)
	}, time.Now)

	got, err := svc.SignIn(context.Background(), "user_fail", account.AuthProfile{Email: "secret-new@example.com", Name: "Secret New", ImageURL: "https://img.example.com/secret.png"})
	if err != nil {
		t.Fatalf("sync failure failed the sign-in: %v", err)
	}
	if got.ID != "u1" || got.Email != "stored@example.com" || got.Name != "Stored" || got.Status != account.StatusDisabled {
		t.Fatalf("returned %+v, want the stored, disabled profile", got)
	}
	if len(reports) != 1 || !strings.Contains(reports[0].Error(), "disk full") {
		t.Fatalf("reports = %v, want one carrying the database error", reports)
	}
	if strings.Contains(reports[0].Error(), "ecret") {
		t.Fatalf("report %q carries profile values", reports[0])
	}
	if !strings.Contains(sqlLog.String(), "disk full") || !strings.Contains(sqlLog.String(), "UPDATE") {
		t.Fatalf("SQL log %q does not report the failed update", sqlLog.String())
	}
	if strings.Contains(sqlLog.String(), "ecret") {
		t.Fatalf("SQL log %q carries profile values", sqlLog.String())
	}

	if err := db.Exec(`DROP TRIGGER refuse_profile`).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SignIn(context.Background(), "user_fail", account.AuthProfile{Email: "secret-new@example.com", Name: "Secret New"}); err != nil {
		t.Fatal(err)
	}
	if stored, _, _ := NewUsers(db, nil).Get(context.Background(), "u1"); stored.Email != "secret-new@example.com" || stored.Name != "Secret New" {
		t.Fatalf("retry stored %q %q, want the new profile", stored.Email, stored.Name)
	}
}

type racingWinner struct{ id, subject, email, status string }

// insertWinnerBeforeCreate makes the first INSERT into users find a row the
// "winner" request has just stored for the same auth subject. The winner is
// written on the loser's own transaction, so the conflict is deterministic.
func insertWinnerBeforeCreate(t *testing.T, db *gorm.DB, w racingWinner) {
	t.Helper()
	done := false
	err := db.Callback().Create().Before("gorm:create").Register("test:insert_winner", func(tx *gorm.DB) {
		if done || tx.Statement.Table != "users" {
			return
		}
		done = true
		now := time.Now()
		if err := tx.Session(&gorm.Session{NewDB: true}).Exec(
			`INSERT INTO users (id, auth_subject, name, email, status, created_at, updated_at, last_login_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			w.id, w.subject, "Winner", w.email, w.status, now, now, now,
		).Error; err != nil {
			t.Errorf("insert winner: %v", err)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
}

// afterCreate runs fn once, right after the loser's INSERT and before its
// transaction commits.
func afterCreate(t *testing.T, db *gorm.DB, fn func(tx *gorm.DB)) {
	t.Helper()
	done := false
	err := db.Callback().Create().After("gorm:create").Register("test:after_create", func(tx *gorm.DB) {
		if done || tx.Statement.Table != "users" {
			return
		}
		done = true
		fn(tx)
	})
	if err != nil {
		t.Fatal(err)
	}
}

// #580: two first requests of a new user race; the one whose insert loses
// carries on as the user the winner created, with the existing-user rules
// (profile sync) applied.
func TestSignInLostInsertReturnsTheWinnerAndSyncsItsProfile(t *testing.T) {
	db := sqlitextest.Open(t)
	hook := &recordingHook{}
	insertWinnerBeforeCreate(t, db, racingWinner{id: "winner-id", subject: "user_race", email: "winner@example.com", status: "disabled"})

	got, err := signInService(db, hook, time.Nanosecond).SignIn(context.Background(), "user_race", account.AuthProfile{Email: "token@example.com"})
	if err != nil {
		t.Fatalf("lost insert failed the request: %v", err)
	}
	if got.ID != "winner-id" || got.Status != account.StatusDisabled || got.Email != "token@example.com" {
		t.Fatalf("returned %+v, want the disabled winner with the token's email", got)
	}
	if stored, _, _ := NewUsers(db, nil).Get(context.Background(), "winner-id"); stored.Email != "token@example.com" {
		t.Fatalf("stored email = %q, want the token's", stored.Email)
	}
	if n := countUsers(t, db); n != 1 {
		t.Fatalf("%d users rows, want 1", n)
	}
	if len(hook.userIDs) != 0 {
		t.Fatalf("hook ran for the loser: %v", hook.userIDs)
	}
}

func TestSignInLostInsertWithTheRowGoneWrapsNotFound(t *testing.T) {
	db := sqlitextest.Open(t)
	insertWinnerBeforeCreate(t, db, racingWinner{id: "winner-id", subject: "user_race", email: "winner@example.com", status: "active"})
	afterCreate(t, db, func(tx *gorm.DB) {
		if err := tx.Session(&gorm.Session{NewDB: true}).Exec(`DELETE FROM users WHERE id = ?`, "winner-id").Error; err != nil {
			t.Errorf("delete winner: %v", err)
		}
	})

	got, err := signInService(db, nil, time.Nanosecond).SignIn(context.Background(), "user_race", account.AuthProfile{Email: "token@example.com"})
	if got != (account.User{}) || !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("got %+v, %v; want no user and gorm.ErrRecordNotFound", got, err)
	}
}

func TestSignInLostInsertWithAFailedReReadKeepsTheCause(t *testing.T) {
	db := sqlitextest.Open(t)
	insertWinnerBeforeCreate(t, db, racingWinner{id: "winner-id", subject: "user_race", email: "winner@example.com", status: "active"})
	readDown := errors.New("read failed")
	armed := false
	afterCreate(t, db, func(*gorm.DB) { armed = true })
	err := db.Callback().Query().Before("gorm:query").Register("test:fail_reread", func(tx *gorm.DB) {
		if armed && tx.Statement.Table == "users" {
			armed = false
			_ = tx.AddError(readDown)
		}
	})
	if err != nil {
		t.Fatal(err)
	}

	got, err := signInService(db, nil, time.Nanosecond).SignIn(context.Background(), "user_race", account.AuthProfile{Email: "token@example.com"})
	if got != (account.User{}) || !errors.Is(err, readDown) {
		t.Fatalf("got %+v, %v; want no user and an error wrapping %v", got, err, readDown)
	}
}

// blockingHook writes a row through the provisioning transaction, then waits
// for release before it returns.
type blockingHook struct {
	entered chan struct{}
	release chan struct{}
	calls   atomic.Int32
}

func (h *blockingHook) NewUser(_ context.Context, tx *gorm.DB, userID, _ string) (func(), error) {
	h.calls.Add(1)
	if err := tx.Exec(`INSERT INTO hook_writes (user_id) VALUES (?)`, userID).Error; err != nil {
		return nil, err
	}
	close(h.entered)
	<-h.release
	return nil, nil
}

type provisioned struct {
	user account.User
	err  error
}

// #596: a concurrent first request of the same user sees no user until the
// hook's writes commit with it, so it never reads a user without its sign-up
// trial. Two first sign-ins produce one row and one hook call.
func TestSignInConcurrentFirstRequestWaitsForTheHook(t *testing.T) {
	db := sqlitextest.Open(t)
	if err := db.Exec(`CREATE TABLE hook_writes (user_id TEXT)`).Error; err != nil {
		t.Fatal(err)
	}
	hook := &blockingHook{entered: make(chan struct{}), release: make(chan struct{})}
	svc := signInService(db, hook, time.Hour)
	p := account.AuthProfile{Email: "first@example.com"}

	first := make(chan provisioned, 1)
	go func() {
		u, err := svc.SignIn(context.Background(), "user_blocked", p)
		first <- provisioned{u, err}
	}()
	select {
	case <-hook.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("the hook never ran")
	}
	second := make(chan provisioned, 1)
	go func() {
		u, err := svc.SignIn(context.Background(), "user_blocked", p)
		second <- provisioned{u, err}
	}()

	select {
	case got := <-second:
		close(hook.release)
		t.Fatalf("second request returned %+v while the hook was still running", got)
	case <-time.After(300 * time.Millisecond):
	}
	close(hook.release)

	a, b := <-first, <-second
	if a.err != nil || b.err != nil {
		t.Fatalf("errors: first=%v second=%v", a.err, b.err)
	}
	if a.user.ID != b.user.ID {
		t.Fatalf("user ids differ: first=%s second=%s", a.user.ID, b.user.ID)
	}
	var written int64
	if err := db.Raw(`SELECT count(*) FROM hook_writes WHERE user_id = ?`, a.user.ID).Scan(&written).Error; err != nil {
		t.Fatal(err)
	}
	if written != 1 || hook.calls.Load() != 1 || countUsers(t, db) != 1 {
		t.Fatalf("hook rows = %d, hook calls = %d, users = %d; want one of each", written, hook.calls.Load(), countUsers(t, db))
	}
}

// writingFailingHook writes a row through the savepoint and then fails.
type writingFailingHook struct{}

func (writingFailingHook) NewUser(_ context.Context, tx *gorm.DB, userID, _ string) (func(), error) {
	if err := tx.Exec(`INSERT INTO hook_writes (user_id) VALUES (?)`, userID).Error; err != nil {
		return nil, err
	}
	return nil, errors.New("ledger down")
}

func TestSignInFailingHookRollsBackItsWritesAndSignInSucceeds(t *testing.T) {
	db := sqlitextest.Open(t)
	if err := db.Exec(`CREATE TABLE hook_writes (user_id TEXT)`).Error; err != nil {
		t.Fatal(err)
	}

	u, err := signInService(db, writingFailingHook{}, time.Hour).SignIn(context.Background(), "user_hook2", account.AuthProfile{Email: "hook2@example.com"})
	if err != nil || u.ID == "" {
		t.Fatalf("got %+v, %v; want a provisioned user", u, err)
	}
	var written int64
	if err := db.Raw(`SELECT count(*) FROM hook_writes`).Scan(&written).Error; err != nil {
		t.Fatal(err)
	}
	if written != 0 || countUsers(t, db) != 1 {
		t.Fatalf("hook rows = %d, users = %d; want the hook's write rolled back and the user kept", written, countUsers(t, db))
	}
}

// rollbackHook makes the outer transaction's commit fail by rolling the
// transaction back underneath it, and returns an after-commit callback.
type rollbackHook struct{ called bool }

func (h *rollbackHook) NewUser(_ context.Context, tx *gorm.DB, _, _ string) (func(), error) {
	if err := tx.Statement.ConnPool.(gorm.TxCommitter).Rollback(); err != nil {
		return nil, err
	}
	return func() { h.called = true }, nil
}

func TestSignInFailedCommitSkipsTheAfterCommitCallback(t *testing.T) {
	db := sqlitextest.Open(t)
	hook := &rollbackHook{}

	got, err := signInService(db, hook, time.Hour).SignIn(context.Background(), "user_commit_fails", account.AuthProfile{Email: "c@example.com"})
	if !errors.Is(err, sql.ErrTxDone) || got != (account.User{}) {
		t.Fatalf("got %+v, %v; want no user and sql.ErrTxDone", got, err)
	}
	if hook.called {
		t.Fatal("after-commit callback ran although the commit failed")
	}
	if n := countUsers(t, db); n != 0 {
		t.Fatalf("%d users rows, want none", n)
	}
}

// failingHook returns an after-commit callback together with an error.
type failingHook struct{ called bool }

func (h *failingHook) NewUser(_ context.Context, _ *gorm.DB, _, _ string) (func(), error) {
	return func() { h.called = true }, errors.New("hook failed")
}

func TestSignInFailedHookSkipsTheAfterCommitCallback(t *testing.T) {
	db := sqlitextest.Open(t)
	hook := &failingHook{}

	got, err := signInService(db, hook, time.Hour).SignIn(context.Background(), "user_hook_fails", account.AuthProfile{Email: "h@example.com"})
	if err != nil || got.ID == "" {
		t.Fatalf("got %+v, %v; want the user and no error", got, err)
	}
	if hook.called {
		t.Fatal("after-commit callback ran although the hook failed")
	}
	if n := countUsers(t, db); n != 1 {
		t.Fatalf("%d users rows, want 1", n)
	}
}

// committingHook returns an after-commit callback that counts the users rows
// it can see from outside the provisioning transaction.
type committingHook struct {
	db      *gorm.DB
	t       *testing.T
	called  bool
	visible int64
}

func (h *committingHook) NewUser(_ context.Context, _ *gorm.DB, _, _ string) (func(), error) {
	return func() {
		h.called = true
		h.visible = countUsers(h.t, h.db)
	}, nil
}

func TestSignInCommittedUserRunsTheAfterCommitCallback(t *testing.T) {
	db := sqlitextest.Open(t)
	hook := &committingHook{db: db, t: t}

	got, err := signInService(db, hook, time.Hour).SignIn(context.Background(), "user_commits", account.AuthProfile{Email: "ok@example.com"})
	if err != nil || got.ID == "" {
		t.Fatalf("got %+v, %v; want the user and no error", got, err)
	}
	if !hook.called || hook.visible != 1 {
		t.Fatalf("callback called=%v saw %d users rows, want it to run and see the committed user", hook.called, hook.visible)
	}
}

func TestUsersGetBySubjectReadsTheProvisionedRow(t *testing.T) {
	db := sqlitextest.Open(t)
	u, err := signInService(db, nil, time.Hour).SignIn(context.Background(), "user_sub", account.AuthProfile{Email: "s@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	users := NewUsers(db, nil)
	got, ok, err := users.GetBySubject(context.Background(), "user_sub")
	if err != nil || !ok || got.ID != u.ID {
		t.Fatalf("GetBySubject = %+v, %v, %v; want %s", got, ok, err, u.ID)
	}
	if _, ok, err := users.GetBySubject(context.Background(), "user_none"); ok || err != nil {
		t.Fatalf("missing subject = %v, %v; want false, nil", ok, err)
	}
}

func TestUsersAdvanceTokensRevokedAtIsMonotonicAndDurableAcrossReopen(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "cutoff.db")
	previous := sqlitex.DB
	t.Cleanup(func() { sqlitex.DB = previous })

	db, err := sqlitex.InitWithLogLevel(dbPath, "warn")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	u, err := signInService(db, nil, time.Hour).SignIn(ctx, "logto_cutoff", account.AuthProfile{Email: "c@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	users := NewUsers(db, nil)

	if err := users.AdvanceTokensRevokedAt(ctx, u.ID, 0); err == nil {
		t.Fatal("cutoff 0: want error")
	}
	if err := users.AdvanceTokensRevokedAt(ctx, "missing-user", 1700000100); !errors.Is(err, account.ErrUserNotFound) {
		t.Fatalf("missing user: err = %v, want ErrUserNotFound", err)
	}

	assertCutoff := func(store *Users, want int64) {
		t.Helper()
		got, ok, err := store.GetBySubject(ctx, "logto_cutoff")
		if err != nil || !ok || got.TokensRevokedAt == nil || *got.TokensRevokedAt != want {
			t.Fatalf("GetBySubject cutoff = %v (ok=%v err=%v), want %d", got.TokensRevokedAt, ok, err, want)
		}
	}

	if err := users.AdvanceTokensRevokedAt(ctx, u.ID, 1700000100); err != nil {
		t.Fatalf("initial advance: %v", err)
	}
	assertCutoff(users, 1700000100)

	// Equal and lower cutoffs must not move the stored cutoff backwards.
	for _, older := range []int64{1700000100, 1700000050} {
		if err := users.AdvanceTokensRevokedAt(ctx, u.ID, older); err != nil {
			t.Fatalf("advance(%d): %v", older, err)
		}
		assertCutoff(users, 1700000100)
	}

	// Higher cutoff advances monotonically.
	if err := users.AdvanceTokensRevokedAt(ctx, u.ID, 1700000250); err != nil {
		t.Fatalf("higher advance: %v", err)
	}
	assertCutoff(users, 1700000250)

	if raw, err := db.DB(); err == nil {
		_ = raw.Close()
	}

	reopened, err := sqlitex.InitWithLogLevel(dbPath, "warn")
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	t.Cleanup(func() {
		if raw, err := reopened.DB(); err == nil {
			_ = raw.Close()
		}
	})
	assertCutoff(NewUsers(reopened, nil), 1700000250)
}
