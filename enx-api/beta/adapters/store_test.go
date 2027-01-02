package adapters_test

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/beta"
	"enx-api/beta/adapters"
	"enx-api/billing/credit"
	"enx-api/dictionary"
	"enx-api/entitlement"
	entadapters "enx-api/entitlement/adapters"
	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

const joinCredits = 500

var at = time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

func newStore(t *testing.T) (*adapters.Store, *gorm.DB) {
	t.Helper()
	db := sqlitextest.Open(t)
	return adapters.NewStore(db, account.NewEmailHMAC("test-key"), func() time.Time { return at }), db
}

func seedUser(t *testing.T, db *gorm.DB, id, email string) {
	t.Helper()
	if err := db.Create(&sqlitex.User{Id: id, AuthSubject: "sub_" + id, Email: email, Status: "active", CreatedAt: at}).Error; err != nil {
		t.Fatal(err)
	}
}

// claimFixture is user u1 (a@example.com) and a fresh 5-claim Alpha link.
func claimFixture(t *testing.T) (*adapters.Store, *gorm.DB, sqlitex.BetaInviteLink) {
	t.Helper()
	store, db := newStore(t)
	seedUser(t, db, "u1", "a@example.com")
	return store, db, seedLink(t, db, "Alpha", "tok1", 5)
}

func seedLink(t *testing.T, db *gorm.DB, program, token string, max int64) sqlitex.BetaInviteLink {
	t.Helper()
	var p sqlitex.BetaProgram
	if err := db.Where("name = ?", program).FirstOrCreate(&p, sqlitex.BetaProgram{Name: program, JoinCredits: joinCredits, CreatedAt: at.UnixMilli()}).Error; err != nil {
		t.Fatal(err)
	}
	l := sqlitex.BetaInviteLink{ProgramId: p.Id, Token: token, MaxClaims: max, CreatedAt: at.UnixMilli()}
	if err := db.Create(&l).Error; err != nil {
		t.Fatal(err)
	}
	return l
}

func count(t *testing.T, db *gorm.DB, model any, where string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := db.Model(model).Where(where, args...).Count(&n).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

// untouched asserts nothing a claim writes exists for user u1.
func untouched(t *testing.T, db *gorm.DB, linkID int64) {
	t.Helper()
	var l sqlitex.BetaInviteLink
	if err := db.First(&l, linkID).Error; err != nil {
		t.Fatal(err)
	}
	if l.ClaimCount != 0 || count(t, db, &sqlitex.BetaMembership{}, "1=1") != 0 ||
		count(t, db, &sqlitex.BetaClaimRecord{}, "1=1") != 0 ||
		count(t, db, &sqlitex.CreditAccount{}, "1=1") != 0 ||
		count(t, db, &sqlitex.CreditTransaction{}, "1=1") != 0 {
		t.Fatalf("claim left writes behind: count=%d", l.ClaimCount)
	}
}

type noSubscriptions struct{}

func (noSubscriptions) IsActiveSubscriber(context.Context, string) (bool, error) { return false, nil }

func TestClaimWritesCountMembershipRecordAndGrant(t *testing.T) {
	store, db := newStore(t)
	seedUser(t, db, "u1", "a@example.com")
	link := seedLink(t, db, "Alpha", "tok1", 5)
	billing := entadapters.NewBilling(db, noSubscriptions{})
	ctx := context.Background()
	before, err := entitlement.NewService(billing).Status(ctx, "u1")
	if err != nil || before.CanUseAI {
		t.Fatalf("before: %+v %v", before, err)
	}

	res, err := store.Claim(ctx, "tok1", "u1")
	if err != nil || res.State != beta.StateClaimable {
		t.Fatalf("Claim = %+v, %v", res, err)
	}

	var l sqlitex.BetaInviteLink
	db.First(&l, link.Id)
	if l.ClaimCount != 1 {
		t.Errorf("claim_count = %d, want 1", l.ClaimCount)
	}
	var m sqlitex.BetaMembership
	if err := db.Where("user_id = ?", "u1").First(&m).Error; err != nil || m.CreditsGranted != joinCredits || m.InviteLinkId != link.Id {
		t.Errorf("membership = %+v, %v", m, err)
	}
	if n := count(t, db, &sqlitex.BetaClaimRecord{}, "identity_hmac = ?", account.NewEmailHMAC("test-key").Of("A@example.com ")); n != 1 {
		t.Errorf("claim records = %d, want 1", n)
	}
	var rows []sqlitex.CreditTransaction
	db.Where("user_id = ?", "u1").Find(&rows)
	if len(rows) != 1 {
		t.Fatalf("ledger rows = %d, want 1", len(rows))
	}
	r := rows[0]
	if r.Type != "GRANT_BETA" || r.Amount != joinCredits || r.BalanceAfter != joinCredits || r.Note != "Alpha" ||
		r.TotalBalanceAfter == nil || *r.TotalBalanceAfter != joinCredits ||
		r.StripeEventId == nil || *r.StripeEventId != fmt.Sprintf("beta:%d", m.Id) {
		t.Errorf("ledger row = %+v", r)
	}
	var acct sqlitex.CreditAccount
	db.Where("user_id = ?", "u1").First(&acct)
	if acct.TopupBalance != joinCredits || acct.TrialBalance != 0 || acct.SubscriptionBalance != 0 {
		t.Errorf("account = %+v", acct)
	}

	after, err := entitlement.NewService(billing).Status(ctx, "u1")
	if err != nil || !after.CanUseAI || after.Subscribed || after.TrialOnly {
		t.Errorf("after: %+v %v", after, err)
	}
	tier, err := dictionary.QuotaTierOf(ctx, billing, "u1")
	if err != nil || tier != dictionary.TierPaid {
		t.Errorf("tier = %v, %v; want paid", tier, err)
	}
}

func TestRaceForTheLastSlot(t *testing.T) {
	store, db := newStore(t)
	link := seedLink(t, db, "Alpha", "tok1", 3)
	const users = 8
	for i := 0; i < users; i++ {
		seedUser(t, db, fmt.Sprintf("u%d", i), fmt.Sprintf("u%d@example.com", i))
	}
	results := make([]beta.State, users)
	var wg sync.WaitGroup
	for i := 0; i < users; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := store.Claim(context.Background(), "tok1", fmt.Sprintf("u%d", i))
			if err != nil {
				t.Errorf("u%d: %v", i, err)
			}
			results[i] = res.State
		}()
	}
	wg.Wait()
	won, full := 0, 0
	for _, s := range results {
		switch s {
		case beta.StateClaimable:
			won++
		case beta.StateFull:
			full++
		default:
			t.Errorf("unexpected state %q", s)
		}
	}
	if won != 3 || full != users-3 {
		t.Fatalf("won=%d full=%d", won, full)
	}
	var l sqlitex.BetaInviteLink
	db.First(&l, link.Id)
	if l.ClaimCount != 3 || count(t, db, &sqlitex.BetaMembership{}, "1=1") != 3 ||
		count(t, db, &sqlitex.CreditTransaction{}, "type = 'GRANT_BETA'") != 3 {
		t.Fatalf("count=%d", l.ClaimCount)
	}
}

func TestRaceDuplicateClaimsOfOneAccountAndOneIdentity(t *testing.T) {
	store, db := newStore(t)
	seedLink(t, db, "Alpha", "tok1", 10)
	// u2 and u3 are two accounts with one trial identity.
	seedUser(t, db, "u1", "a@example.com")
	seedUser(t, db, "u2", "b@example.com")
	seedUser(t, db, "u3", " B@Example.com")
	ids := []string{"u1", "u1", "u1", "u2", "u3", "u3"}
	results := make([]beta.State, len(ids))
	var wg sync.WaitGroup
	for i, id := range ids {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := store.Claim(context.Background(), "tok1", id)
			if err != nil {
				t.Errorf("%s: %v", id, err)
			}
			results[i] = res.State
		}()
	}
	wg.Wait()
	won := 0
	for i, s := range results {
		switch s {
		case beta.StateClaimable:
			won++
		case beta.StateAlreadyMember, beta.StateAlreadyClaimed:
		default:
			t.Errorf("%s: unexpected state %q", ids[i], s)
		}
	}
	if won != 2 || count(t, db, &sqlitex.CreditTransaction{}, "type = 'GRANT_BETA'") != 2 ||
		count(t, db, &sqlitex.BetaClaimRecord{}, "1=1") != 2 {
		t.Fatalf("won=%d", won)
	}
}

func TestClaimRollsBackOnEveryWriteFailure(t *testing.T) {
	for _, tc := range []struct{ name, table string }{
		{"membership", "beta_memberships"},
		{"claim record", "beta_claim_records"},
		{"credit account", "credit_accounts"},
		{"ledger row", "credit_transactions"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store, db, link := claimFixture(t)
			if err := db.Exec("CREATE TRIGGER fail_write BEFORE INSERT ON " + tc.table +
				" BEGIN SELECT RAISE(ABORT, 'injected'); END").Error; err != nil {
				t.Fatal(err)
			}
			if _, err := store.Claim(context.Background(), "tok1", "u1"); err == nil {
				t.Fatal("Claim succeeded despite the injected failure")
			}
			untouched(t, db, link.Id)
		})
	}
}

func TestLateBalanceUpdateFailureRollsBack(t *testing.T) {
	store, db := newStore(t)
	seedUser(t, db, "u1", "a@example.com")
	link := seedLink(t, db, "Alpha", "tok1", 5)
	// The account row exists, so the failing write is the balance UPDATE.
	db.Exec("INSERT INTO credit_accounts (user_id, updated_at) VALUES ('u1', 1)")
	db.Exec("CREATE TRIGGER fail_write BEFORE UPDATE ON credit_accounts BEGIN SELECT RAISE(ABORT, 'injected'); END")
	if _, err := store.Claim(context.Background(), "tok1", "u1"); err == nil {
		t.Fatal("Claim succeeded despite the injected failure")
	}
	var l sqlitex.BetaInviteLink
	db.First(&l, link.Id)
	if l.ClaimCount != 0 || count(t, db, &sqlitex.BetaMembership{}, "1=1") != 0 ||
		count(t, db, &sqlitex.BetaClaimRecord{}, "1=1") != 0 || count(t, db, &sqlitex.CreditTransaction{}, "1=1") != 0 {
		t.Fatalf("left writes behind: count=%d", l.ClaimCount)
	}
}

func TestClaimDuringDeletionAndForAMissingUser(t *testing.T) {
	store, db := newStore(t)
	seedUser(t, db, "u1", "a@example.com")
	link := seedLink(t, db, "Alpha", "tok1", 5)
	db.Exec("INSERT INTO account_deletion_gates (user_id, state, started_at, updated_at) VALUES ('u1', 'in_progress', 1, 1)")
	if _, err := store.Claim(context.Background(), "tok1", "u1"); !errors.Is(err, credit.ErrDeletionInProgress) {
		t.Fatalf("err = %v, want ErrDeletionInProgress", err)
	}
	untouched(t, db, link.Id)
	if _, err := store.Claim(context.Background(), "tok1", "ghost"); !errors.Is(err, credit.ErrNoUser) {
		t.Fatalf("err = %v, want ErrNoUser", err)
	}
	untouched(t, db, link.Id)
}

func TestIdentityStaysClaimedAfterAccountDeletionButNotInAnotherProgram(t *testing.T) {
	store, db := newStore(t)
	seedUser(t, db, "u1", "a@example.com")
	seedLink(t, db, "Alpha", "tok1", 5)
	seedLink(t, db, "Beta", "tok2", 5)
	ctx := context.Background()
	if res, err := store.Claim(ctx, "tok1", "u1"); err != nil || res.State != beta.StateClaimable {
		t.Fatalf("first claim: %+v %v", res, err)
	}
	db.Exec("DELETE FROM beta_memberships WHERE user_id = 'u1'")
	db.Exec("DELETE FROM users WHERE id = 'u1'")
	seedUser(t, db, "u2", "A@example.com")

	if res, _ := store.Claim(ctx, "tok1", "u2"); res.State != beta.StateAlreadyClaimed {
		t.Errorf("same program = %q, want already_claimed", res.State)
	}
	if res, _ := store.Claim(ctx, "tok2", "u2"); res.State != beta.StateClaimable {
		t.Errorf("other program = %q, want claimable", res.State)
	}
}

func TestEndedMembershipIsAlreadyClaimedAndRefusalsWriteNothing(t *testing.T) {
	store, db := newStore(t)
	seedUser(t, db, "u1", "a@example.com")
	link := seedLink(t, db, "Alpha", "tok1", 5)
	ended := at.UnixMilli()
	reason := "removed"
	db.Create(&sqlitex.BetaMembership{ProgramId: link.ProgramId, UserId: "u1", InviteLinkId: link.Id, StartedAt: 1, EndedAt: &ended, EndReason: &reason})
	res, err := store.Claim(context.Background(), "tok1", "u1")
	if err != nil || res.State != beta.StateAlreadyClaimed {
		t.Fatalf("Claim = %+v, %v", res, err)
	}
	var l sqlitex.BetaInviteLink
	db.First(&l, link.Id)
	if l.ClaimCount != 0 || count(t, db, &sqlitex.CreditTransaction{}, "1=1") != 0 || count(t, db, &sqlitex.BetaClaimRecord{}, "1=1") != 0 {
		t.Fatal("a refusal wrote")
	}
}

// The membership end reason is loaded with the snapshot. A repeat claim
// reports it and writes nothing more. A link-only read stays account-free.
func TestLoadCarriesTheMembershipEndReason(t *testing.T) {
	tests := []struct {
		name       string
		finish     func(t *testing.T, db *gorm.DB, memberID, programID int64)
		wantState  beta.State
		wantReason string
		active     bool
	}{
		{name: "removed", finish: func(t *testing.T, db *gorm.DB, memberID, _ int64) {
			if _, err := adapters.NewAdminStore(db).RemoveMember(context.Background(), memberID, func() time.Time { return at }); err != nil {
				t.Fatal(err)
			}
		}, wantState: beta.StateAlreadyClaimed, wantReason: beta.EndReasonRemoved},
		{name: "active member", finish: func(*testing.T, *gorm.DB, int64, int64) {}, wantState: beta.StateAlreadyMember, active: true},
		{name: "program end", finish: func(t *testing.T, db *gorm.DB, _, programID int64) {
			if _, err := adapters.NewAdminStore(db).EndProgram(context.Background(), programID, func() time.Time { return at }); err != nil {
				t.Fatal(err)
			}
		}, wantState: beta.StateProgramEnded, wantReason: beta.EndReasonProgramEnded},
		{name: "claim record without a membership", finish: func(t *testing.T, db *gorm.DB, memberID, _ int64) {
			if err := db.Delete(&sqlitex.BetaMembership{}, memberID).Error; err != nil {
				t.Fatal(err)
			}
		}, wantState: beta.StateAlreadyClaimed},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store, db, link := claimFixture(t)
			ctx := context.Background()
			res, err := store.Claim(ctx, "tok1", "u1")
			if err != nil || res.State != beta.StateClaimable || res.EndReason != "" {
				t.Fatalf("first claim = %+v %v", res, err)
			}
			var member sqlitex.BetaMembership
			if err := db.Where("user_id = ?", "u1").First(&member).Error; err != nil {
				t.Fatal(err)
			}
			tc.finish(t, db, member.Id, link.ProgramId)

			snap, err := store.Snapshot(ctx, "tok1", "u1")
			// An active member also has a claim record, so Claimed can be true
			// beside ActiveMember. Evaluate still prefers the active membership.
			if err != nil || snap.EndReason != tc.wantReason || snap.ActiveMember != tc.active || (!tc.active && !snap.Claimed) {
				t.Fatalf("snapshot end %q active %v claimed %v, want end %q active %v (%v)",
					snap.EndReason, snap.ActiveMember, snap.Claimed, tc.wantReason, tc.active, err)
			}
			linkSnap, err := store.Link(ctx, "tok1")
			if err != nil || linkSnap.EndReason != "" || linkSnap.ActiveMember || linkSnap.Claimed {
				t.Fatalf("link snapshot = %+v %v, want no account fields", linkSnap, err)
			}
			members := count(t, db, &sqlitex.BetaMembership{}, "1=1")
			records := count(t, db, &sqlitex.BetaClaimRecord{}, "1=1")
			txs := count(t, db, &sqlitex.CreditTransaction{}, "1=1")
			var invite sqlitex.BetaInviteLink
			if err := db.First(&invite, link.Id).Error; err != nil {
				t.Fatal(err)
			}
			res, err = store.Claim(ctx, "tok1", "u1")
			if err != nil || res.State != tc.wantState || res.EndReason != tc.wantReason {
				t.Fatalf("repeat = %+v %v, want %s %q", res, err, tc.wantState, tc.wantReason)
			}
			var again sqlitex.BetaInviteLink
			if err := db.First(&again, link.Id).Error; err != nil {
				t.Fatal(err)
			}
			if again.ClaimCount != invite.ClaimCount ||
				count(t, db, &sqlitex.BetaMembership{}, "1=1") != members ||
				count(t, db, &sqlitex.BetaClaimRecord{}, "1=1") != records ||
				count(t, db, &sqlitex.CreditTransaction{}, "1=1") != txs {
				t.Fatalf("repeat wrote: claim_count %d -> %d", invite.ClaimCount, again.ClaimCount)
			}
		})
	}
}

// The scheduled end is judged on the clock read once the claim transaction
// has started, not on an earlier sample (ADR-123 Decision 4): the clock below
// is before ends_at until the claim's transaction holds the writer lock and at
// ends_at after that, so a read moved ahead of the transaction sees "before".
func TestClaimIsRefusedWhenTheTransactionStartsAtTheScheduledEnd(t *testing.T) {
	ends := at.Add(time.Hour)
	db := sqlitextest.Open(t)
	clock, arm := sqlitextest.ClockCrossingAtBegin(db, ends.Add(-time.Second), ends)
	store := adapters.NewStore(db, account.NewEmailHMAC("test-key"), clock)
	seedUser(t, db, "u1", "a@example.com")
	link := seedLink(t, db, "Alpha", "tok1", 5)
	db.Model(&sqlitex.BetaProgram{}).Where("id = ?", link.ProgramId).Update("ends_at", ends.UnixMilli())

	arm()
	res, err := store.Claim(context.Background(), "tok1", "u1")
	if err != nil || res.State != beta.StateProgramEnded {
		t.Fatalf("Claim = %+v, %v, want program_ended", res, err)
	}
	untouched(t, db, link.Id)
}
