package billing

import (
	"context"
	"database/sql"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/account"
	accountadapters "enx-api/account/adapters"
	"enx-api/billing/credit"
	"enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

const provisionTrial = 100

// testSignIn is the production sign-in over the test database in sqlitex.DB
// with h as the new-user hook.
func testSignIn(h accountadapters.NewUserHook) func(context.Context, string, account.AuthProfile) (account.User, error) {
	return account.NewSignIn(accountadapters.NewUsers(sqlitex.DB, h), time.Hour, nil, time.Now).SignIn
}

func trialGrantCounting(observed *atomic.Int32) TrialGrant {
	return TrialGrant{Amount: provisionTrial, TTL: 7 * 24 * time.Hour, EmailHMAC: fakeHMAC,
		Observe: func() { observed.Add(1) }}
}

// pausedHook waits for release before delegating to the real grant.
type pausedHook struct {
	grant   TrialGrant
	release chan struct{}
}

func (h pausedHook) NewUser(ctx context.Context, tx *gorm.DB, userID, email string) (func(), error) {
	<-h.release
	return h.grant.NewUser(ctx, tx, userID, email)
}

type provisionedTrial struct {
	userID  string
	balance int64
	err     error
}

// #596: every overlapping first request of a new user reads the full trial
// as soon as its own sign-in returns.
func TestConcurrentFirstRequestsAllSeeTheTrial(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := credit.NewLedger(db)
	const clerkID = "user_concurrent_trial"
	var observed atomic.Int32
	release := make(chan struct{})
	signIn := testSignIn(pausedHook{grant: trialGrantCounting(&observed), release: release})
	p := account.AuthProfile{Email: "concurrent-trial@example.com"}

	const callers = 4
	results := make(chan provisionedTrial, callers)
	var wg sync.WaitGroup
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			u, err := signIn(context.Background(), clerkID, p)
			if err != nil {
				results <- provisionedTrial{err: err}
				return
			}
			balance, _, err := ledger.Trial(context.Background(), u.ID)
			results <- provisionedTrial{userID: u.ID, balance: balance, err: err}
		}()
	}
	time.AfterFunc(300*time.Millisecond, func() { close(release) })
	wg.Wait()
	close(results)

	var userID string
	for r := range results {
		if r.err != nil {
			t.Fatalf("caller failed: %v", r.err)
		}
		if userID == "" {
			userID = r.userID
		}
		if r.userID != userID || r.balance != provisionTrial {
			t.Errorf("caller got user %s with trial %d, want user %s with %d", r.userID, r.balance, userID, provisionTrial)
		}
	}
	var grants int64
	if err := db.Model(&schema.CreditTransaction{}).
		Where("user_id = ? AND type = ?", userID, credit.TypeGrantTrial).Count(&grants).Error; err != nil {
		t.Fatal(err)
	}
	if grants != 1 || observed.Load() != 1 {
		t.Fatalf("%d GRANT_TRIAL rows and %d observed grants, want 1 and 1", grants, observed.Load())
	}
}

// ADR-048: a failed grant is logged and never fails sign-in, and it leaves
// none of its writes behind.
func TestFailedTrialGrantLeavesNoPartialGrant(t *testing.T) {
	db := sqlitextest.Open(t)
	ledger := credit.NewLedger(db)
	const clerkID = "user_failed_trial"
	if err := db.Exec(`CREATE TRIGGER refuse_ledger BEFORE INSERT ON credit_transactions BEGIN SELECT RAISE(ABORT, 'ledger down'); END`).Error; err != nil {
		t.Fatal(err)
	}
	var observed atomic.Int32
	signIn := testSignIn(trialGrantCounting(&observed))

	u, err := signIn(context.Background(), clerkID, account.AuthProfile{Email: "failed-trial@example.com"})
	if err != nil {
		t.Fatalf("a failed grant failed the sign-in: %v", err)
	}
	if stored, ok, err := accountadapters.NewUsers(db, nil).GetBySubject(context.Background(), clerkID); err != nil || !ok || stored.ID != u.ID {
		t.Fatalf("stored user %q (found %v, err %v), want %q", stored.ID, ok, err, u.ID)
	}
	var trialGrants, ledgerRows int64
	if err := db.Model(&schema.TrialGrant{}).Where("user_id = ?", u.ID).Count(&trialGrants).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&schema.CreditTransaction{}).Where("user_id = ?", u.ID).Count(&ledgerRows).Error; err != nil {
		t.Fatal(err)
	}
	balance, _, err := ledger.Trial(context.Background(), u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if trialGrants != 0 || ledgerRows != 0 || balance != 0 {
		t.Fatalf("trial_grants=%d ledger=%d trial=%d, want no grant left behind", trialGrants, ledgerRows, balance)
	}
	if observed.Load() != 0 {
		t.Fatalf("observed %d grants, want none", observed.Load())
	}
}

// failingCommitHook makes the real grant, then rolls the transaction back
// underneath enx so the outer commit fails.
type failingCommitHook struct{ grant TrialGrant }

func (h failingCommitHook) NewUser(ctx context.Context, tx *gorm.DB, userID, email string) (func(), error) {
	afterCommit, err := h.grant.NewUser(ctx, tx, userID, email)
	if err != nil {
		return nil, err
	}
	if err := tx.Statement.ConnPool.(gorm.TxCommitter).Rollback(); err != nil {
		return nil, err
	}
	return afterCommit, nil
}

// enx_trial_grants_total counts committed grants only.
func TestTrialGrantIsNotCountedWhenProvisioningFailsToCommit(t *testing.T) {
	sqlitextest.Open(t)
	const clerkID = "user_uncommitted_trial"
	var observed atomic.Int32
	signIn := testSignIn(failingCommitHook{grant: trialGrantCounting(&observed)})

	got, err := signIn(context.Background(), clerkID, account.AuthProfile{Email: "uncommitted-trial@example.com"})
	if !errors.Is(err, sql.ErrTxDone) || got.ID != "" {
		t.Fatalf("got user %+v, err %v; want no user and sql.ErrTxDone", got, err)
	}
	if observed.Load() != 0 {
		t.Fatalf("observed %d grants for a provisioning that never committed", observed.Load())
	}
	if stored, ok, err := accountadapters.NewUsers(sqlitex.DB, nil).GetBySubject(context.Background(), clerkID); err != nil || ok {
		t.Fatalf("user %s stored (found %v, err %v), want none", stored.ID, ok, err)
	}
}
