// Package adapters binds the beta domain to SQLite and the credit ledger.
package adapters

import (
	"context"
	"errors"
	"strings"
	"time"

	"enx-api/account"
	"enx-api/beta"
	"enx-api/billing/credit"
	sqlitex "enx-api/schema"

	"gorm.io/gorm"
)

// Store is beta.Repository over the application database. db must be opened
// with _txlock=immediate, as sqlitex does, so a claim takes the write lock
// before it reads.
type Store struct {
	db      *gorm.DB
	hmac    account.EmailHMAC
	now     func() time.Time
	welcome *WelcomeMailer
}

var _ beta.Repository = (*Store)(nil)

// NewStore returns the Store over db. hmac derives the trial identity key
// from the local account email; now is read inside each claim transaction.
func NewStore(db *gorm.DB, hmac account.EmailHMAC, now func() time.Time) *Store {
	return &Store{db: db, hmac: hmac, now: now}
}

// WithWelcome queues mail in the claim transaction when the mailer is enabled.
func (s *Store) WithWelcome(mailer *WelcomeMailer) *Store {
	s.welcome = mailer
	return s
}

type loaded struct {
	snap      beta.Snapshot
	linkID    int64
	programID int64
}

// loadLink reads the link of token and its program: the link-level part of the
// Snapshot, with no account fields. An unknown token yields a zero loaded.
func loadLink(tx *gorm.DB, token string) (loaded, error) {
	var links []sqlitex.BetaInviteLink
	if err := tx.Where("token = ?", token).Limit(1).Find(&links).Error; err != nil {
		return loaded{}, err
	}
	if len(links) == 0 {
		return loaded{}, nil
	}
	link := links[0]
	var program sqlitex.BetaProgram
	if err := tx.First(&program, link.ProgramId).Error; err != nil {
		return loaded{}, err
	}
	snap := beta.Snapshot{
		Found:         true,
		ProgramName:   program.Name,
		ProgramEnded:  program.EndedAt != nil,
		ProgramEndsAt: msPtr(program.EndsAt),
		JoinCredits:   program.JoinCredits,
		JoinExpiry:    beta.JoinExpiry{Days: program.JoinCreditsExpiryDays},
		MaxClaims:     link.MaxClaims,
		ClaimCount:    link.ClaimCount,
		Revoked:       link.RevokedAt != nil,
	}
	if link.AllowedEmail != nil {
		snap.AllowedEmail = *link.AllowedEmail
	}
	if link.ExpiresAt != nil {
		t := time.UnixMilli(*link.ExpiresAt)
		snap.ExpiresAt = &t
	}
	return loaded{snap: snap, linkID: link.Id, programID: link.ProgramId}, nil
}

// load reads the facts for token and userID through tx. A user with no users
// row yields credit.ErrNoUser.
func (s *Store) load(tx *gorm.DB, token, userID string) (loaded, error) {
	l, err := loadLink(tx, token)
	if err != nil || !l.snap.Found {
		return loaded{}, err
	}
	snap := l.snap
	var users []sqlitex.User
	if err := tx.Select("email").Where("id = ?", userID).Limit(1).Find(&users).Error; err != nil {
		return loaded{}, err
	}
	if len(users) == 0 {
		return loaded{}, credit.ErrNoUser
	}
	email := users[0].Email
	identity := s.hmac.Of(email)
	snap.AccountEmail, snap.IdentityKey = email, identity

	var memberships []sqlitex.BetaMembership
	if err := tx.Where("program_id = ? AND user_id = ?", l.programID, userID).Limit(1).Find(&memberships).Error; err != nil {
		return loaded{}, err
	}
	if len(memberships) > 0 {
		m := memberships[0]
		snap.ActiveMember = m.EndedAt == nil
		snap.Claimed = !snap.ActiveMember
		if m.EndReason != nil {
			snap.EndReason = *m.EndReason
		}
	}
	if identity != "" && !snap.Claimed {
		var n int64
		if err := tx.Model(&sqlitex.BetaClaimRecord{}).
			Where("program_id = ? AND identity_hmac = ?", l.programID, identity).Count(&n).Error; err != nil {
			return loaded{}, err
		}
		snap.Claimed = n > 0
	}
	return loaded{snap: snap, linkID: l.linkID, programID: l.programID}, nil
}

// Link is the read-only, account-free view of token.
func (s *Store) Link(ctx context.Context, token string) (beta.Snapshot, error) {
	l, err := loadLink(s.db.WithContext(ctx), token)
	return l.snap, err
}

// Snapshot is the read-only view of token for userID.
func (s *Store) Snapshot(ctx context.Context, token, userID string) (beta.Snapshot, error) {
	l, err := s.load(s.db.WithContext(ctx), token, userID)
	return l.snap, err
}

// Claim runs the claim rules and writes in one transaction: it raises the
// link's count while it is below the cap, inserts the membership and the
// claim record, and grants the join credits. Any failure rolls all of it
// back. The clock is read once the transaction has started, so a program's
// scheduled end is judged at the moment the write lock is held (ADR-123
// Decision 4).
func (s *Store) Claim(ctx context.Context, token, userID string) (beta.ClaimResult, error) {
	var res beta.ClaimResult
	var at time.Time
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		at = s.now()
		l, err := s.load(tx, token, userID)
		if err != nil {
			return err
		}
		if state := beta.Evaluate(l.snap, at); state != beta.StateClaimable {
			res = beta.ClaimResult{State: state, EndReason: l.snap.EndReason}
			return nil
		}
		raised := tx.Model(&sqlitex.BetaInviteLink{}).
			Where("id = ? AND claim_count < max_claims", l.linkID).
			Update("claim_count", gorm.Expr("claim_count + 1"))
		if raised.Error != nil {
			return raised.Error
		}
		if raised.RowsAffected == 0 {
			res = beta.ClaimResult{State: beta.StateFull}
			return nil
		}
		nowMs := at.UnixMilli()
		member := sqlitex.BetaMembership{
			ProgramId: l.programID, UserId: userID, InviteLinkId: l.linkID,
			CreditsGranted: l.snap.JoinCredits, StartedAt: nowMs,
		}
		if err := tx.Create(&member).Error; err != nil {
			return err
		}
		if err := tx.Create(&sqlitex.BetaClaimRecord{
			ProgramId: l.programID, IdentityHmac: l.snap.IdentityKey, CreatedAt: nowMs,
		}).Error; err != nil {
			return err
		}
		creditsExpireAt, err := credit.GrantBetaTx(tx, userID, member.Id, l.snap.JoinCredits, l.snap.ProgramName, at, l.snap.JoinExpiry.At(at))
		if err != nil {
			return err
		}
		if s.welcome != nil {
			if err := s.welcome.queue(tx, member, l.snap); err != nil {
				return err
			}
		}
		res = beta.ClaimResult{State: beta.StateClaimable, CreditsExpireAt: creditsExpireAt, Membership: beta.Membership{
			ID: member.Id, ProgramName: l.snap.ProgramName, CreditsGranted: l.snap.JoinCredits, StartedAt: at, JoinExpiry: l.snap.JoinExpiry,
		}}
		return nil
	})
	if err != nil && isUniqueViolation(err) {
		// A concurrent claim won; the transaction is rolled back, so
		// classify from what is committed.
		l, lerr := s.load(s.db.WithContext(ctx), token, userID)
		if lerr != nil {
			return beta.ClaimResult{}, lerr
		}
		if state := beta.Evaluate(l.snap, at); state != beta.StateClaimable {
			return beta.ClaimResult{State: state, EndReason: l.snap.EndReason}, nil
		}
	}
	if err != nil {
		return beta.ClaimResult{}, err
	}
	return res, nil
}

func isUniqueViolation(err error) bool {
	return err != nil && !errors.Is(err, context.Canceled) && strings.Contains(err.Error(), "UNIQUE constraint failed")
}
