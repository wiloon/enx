package adapters

import (
	"context"
	"errors"
	"time"

	"enx-api/beta"
	sqlitex "enx-api/schema"

	"gorm.io/gorm"
)

// AdminStore is beta.AdminRepository over the application database.
type AdminStore struct{ db *gorm.DB }

var _ beta.AdminRepository = (*AdminStore)(nil)

func NewAdminStore(db *gorm.DB) *AdminStore { return &AdminStore{db: db} }

func msPtr(ms *int64) *time.Time {
	if ms == nil {
		return nil
	}
	t := time.UnixMilli(*ms)
	return &t
}

func programOf(p sqlitex.BetaProgram) beta.Program {
	return beta.Program{ID: p.Id, Name: p.Name, JoinCredits: p.JoinCredits, JoinExpiry: beta.JoinExpiry{Days: p.JoinCreditsExpiryDays}, CreatedAt: time.UnixMilli(p.CreatedAt), EndedAt: msPtr(p.EndedAt), EndsAt: msPtr(p.EndsAt), ArchivedAt: msPtr(p.ArchivedAt)}
}

func linkOf(l sqlitex.BetaInviteLink, programEnded bool, at time.Time) beta.Link {
	out := beta.Link{
		ID: l.Id, ProgramID: l.ProgramId, Token: l.Token, MaxClaims: l.MaxClaims, ClaimCount: l.ClaimCount,
		ExpiresAt: msPtr(l.ExpiresAt), RevokedAt: msPtr(l.RevokedAt), CreatedAt: time.UnixMilli(l.CreatedAt),
	}
	if l.AllowedEmail != nil {
		out.AllowedEmail = *l.AllowedEmail
	}
	out.State = beta.LinkState(programEnded, l.RevokedAt != nil, out.ExpiresAt, l.ClaimCount, l.MaxClaims, at)
	return out
}

func memberOf(m sqlitex.BetaMembership, email string) beta.Member {
	out := beta.Member{
		ID: m.Id, ProgramID: m.ProgramId, UserID: m.UserId, Email: email, CreditsGranted: m.CreditsGranted,
		StartedAt: time.UnixMilli(m.StartedAt), EndedAt: msPtr(m.EndedAt),
	}
	if m.EndReason != nil {
		out.EndReason = *m.EndReason
	}
	return out
}

// membershipEnd is when a membership ended as of at and why: its stored end
// and reason, else (ADR-123 Decision 6) the scheduled end of its program once
// passed with program_ended, else nil.
func membershipEnd(endedAt *int64, reason *string, programEndsAt *int64, at time.Time) (*time.Time, string) {
	if endedAt != nil {
		r := ""
		if reason != nil {
			r = *reason
		}
		return msPtr(endedAt), r
	}
	if end := beta.EffectiveEnd(nil, msPtr(programEndsAt), at); end != nil {
		return end, beta.EndReasonProgramEnded
	}
	return nil, ""
}

// endedAtMs is when p ended as of at (ADR-123): its stored end, else its
// scheduled end once passed, else nil.
func endedAtMs(p sqlitex.BetaProgram, at time.Time) *int64 {
	if end := beta.EffectiveEnd(msPtr(p.EndedAt), msPtr(p.EndsAt), at); end != nil {
		ms := end.UnixMilli()
		return &ms
	}
	return nil
}

func (s *AdminStore) program(tx *gorm.DB, id int64) (sqlitex.BetaProgram, error) {
	var p sqlitex.BetaProgram
	err := tx.First(&p, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return p, beta.ErrNotFound
	}
	return p, err
}

func (s *AdminStore) ListPrograms(ctx context.Context) ([]beta.Program, error) {
	var rows []sqlitex.BetaProgram
	if err := s.db.WithContext(ctx).Order("id DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]beta.Program, len(rows))
	for i, r := range rows {
		out[i] = programOf(r)
	}
	return out, nil
}

func (s *AdminStore) CreateProgram(ctx context.Context, name string, joinCredits int64, expiry beta.JoinExpiry, endsAt, at time.Time) (beta.Program, error) {
	endsMs := endsAt.UnixMilli()
	p := sqlitex.BetaProgram{Name: name, JoinCredits: joinCredits, JoinCreditsExpiryDays: expiry.Days, CreatedAt: at.UnixMilli(), EndsAt: &endsMs}
	if err := s.db.WithContext(ctx).Create(&p).Error; err != nil {
		return beta.Program{}, err
	}
	return programOf(p), nil
}

// endProgramRows sets ended_at on program id and, with reason program_ended,
// on its still-active memberships, in the caller's transaction. It returns how
// many memberships it ended.
func endProgramRows(tx *gorm.DB, id, ms int64) (int64, error) {
	if err := tx.Model(&sqlitex.BetaProgram{}).Where("id = ?", id).Update("ended_at", ms).Error; err != nil {
		return 0, err
	}
	res := tx.Model(&sqlitex.BetaMembership{}).Where("program_id = ? AND ended_at IS NULL", id).
		Updates(map[string]any{"ended_at": ms, "end_reason": beta.EndReasonProgramEnded})
	return res.RowsAffected, res.Error
}

// EndProgram sets the program's ended_at and ends its still-active
// memberships in one transaction; an ended program is returned unchanged. A
// program past its scheduled end keeps that instant, not the later click time.
func (s *AdminStore) EndProgram(ctx context.Context, id int64, now func() time.Time) (beta.Program, error) {
	return s.changeProgram(ctx, id, now, func(tx *gorm.DB, p *sqlitex.BetaProgram, at time.Time) error {
		if p.EndedAt == nil {
			ms := at.UnixMilli()
			if end := endedAtMs(*p, at); end != nil {
				ms = *end
			}
			if _, err := endProgramRows(tx, id, ms); err != nil {
				return err
			}
			p.EndedAt = &ms
		}
		return nil
	})
}

// changeProgram reads program id inside a writer transaction, lets change
// update it and its rows, and returns the program as changed. now is sampled
// once the transaction holds the lock.
func (s *AdminStore) changeProgram(ctx context.Context, id int64, now func() time.Time, change func(tx *gorm.DB, p *sqlitex.BetaProgram, at time.Time) error) (beta.Program, error) {
	var out beta.Program
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		at := now()
		p, err := s.program(tx, id)
		if err != nil {
			return err
		}
		if err := change(tx, &p, at); err != nil {
			return err
		}
		out = programOf(p)
		out.EndedAt = beta.EffectiveEnd(out.EndedAt, out.EndsAt, at)
		return nil
	})
	return out, err
}

// ExtendProgram moves the scheduled end of a running program later. The
// program is read inside the writer transaction, so a request that queued for
// the lock across ends_at is refused as ended, and the new end must be strictly
// later than the stored one and inside the safety bound (ADR-123 Decision 6).
func (s *AdminStore) ExtendProgram(ctx context.Context, id int64, endsAt time.Time, now func() time.Time) (beta.Program, error) {
	return s.changeProgram(ctx, id, now, func(tx *gorm.DB, p *sqlitex.BetaProgram, at time.Time) error {
		if err := beta.ValidateExtension(msPtr(p.EndedAt), msPtr(p.EndsAt), endsAt, at); err != nil {
			return err
		}
		ms := endsAt.UnixMilli()
		if err := tx.Model(&sqlitex.BetaProgram{}).Where("id = ?", id).Update("ends_at", ms).Error; err != nil {
			return err
		}
		p.EndsAt = &ms
		return nil
	})
}

func (s *AdminStore) CreateLink(ctx context.Context, in beta.LinkInput, now func() time.Time) (beta.Link, error) {
	var out beta.Link
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		at := now()
		p, err := s.program(tx, in.ProgramID)
		if err != nil {
			return err
		}
		if endedAtMs(p, at) != nil {
			return beta.ErrProgramEnded
		}
		l := sqlitex.BetaInviteLink{
			ProgramId: in.ProgramID, Token: in.Token, MaxClaims: in.MaxClaims, CreatedAt: at.UnixMilli(),
		}
		if in.AllowedEmail != "" {
			l.AllowedEmail = &in.AllowedEmail
		}
		if in.ExpiresAt != nil {
			ms := in.ExpiresAt.UnixMilli()
			l.ExpiresAt = &ms
		}
		if err := tx.Create(&l).Error; err != nil {
			return err
		}
		out = linkOf(l, false, at)
		return nil
	})
	return out, err
}

func (s *AdminStore) ListLinks(ctx context.Context, programID int64, at time.Time) ([]beta.Link, error) {
	p, err := s.program(s.db.WithContext(ctx), programID)
	if err != nil {
		return nil, err
	}
	var rows []sqlitex.BetaInviteLink
	if err := s.db.WithContext(ctx).Where("program_id = ?", programID).Order("id DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]beta.Link, len(rows))
	for i, r := range rows {
		out[i] = linkOf(r, endedAtMs(p, at) != nil, at)
	}
	return out, nil
}

// RevokeLink revokes the link; a revoked link keeps its first revoked_at.
func (s *AdminStore) RevokeLink(ctx context.Context, id int64, now func() time.Time) (beta.Link, error) {
	var out beta.Link
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		at := now()
		var l sqlitex.BetaInviteLink
		if err := tx.First(&l, id).Error; errors.Is(err, gorm.ErrRecordNotFound) {
			return beta.ErrNotFound
		} else if err != nil {
			return err
		}
		if l.RevokedAt == nil {
			ms := at.UnixMilli()
			if err := tx.Model(&sqlitex.BetaInviteLink{}).Where("id = ?", id).Update("revoked_at", ms).Error; err != nil {
				return err
			}
			l.RevokedAt = &ms
		}
		p, err := s.program(tx, l.ProgramId)
		if err != nil {
			return err
		}
		out = linkOf(l, endedAtMs(p, at) != nil, at)
		return nil
	})
	return out, err
}

// ListMembers reports a membership of a program past its scheduled end as
// ended at that instant, even before a sweep has stored it.
func (s *AdminStore) ListMembers(ctx context.Context, programID int64, at time.Time) ([]beta.Member, error) {
	p, err := s.program(s.db.WithContext(ctx), programID)
	if err != nil {
		return nil, err
	}
	var rows []sqlitex.BetaMembership
	if err := s.db.WithContext(ctx).Where("program_id = ?", programID).Order("id").Find(&rows).Error; err != nil {
		return nil, err
	}
	emails, err := s.emails(ctx, rows)
	if err != nil {
		return nil, err
	}
	out := make([]beta.Member, len(rows))
	for i, r := range rows {
		out[i] = memberOf(r, emails[r.UserId])
		out[i].EndedAt, out[i].EndReason = membershipEnd(r.EndedAt, r.EndReason, p.EndsAt, at)
	}
	return out, nil
}

func (s *AdminStore) emails(ctx context.Context, rows []sqlitex.BetaMembership) (map[string]string, error) {
	ids := make([]string, len(rows))
	for i, r := range rows {
		ids[i] = r.UserId
	}
	out := map[string]string{}
	if len(ids) == 0 {
		return out, nil
	}
	var users []sqlitex.User
	if err := s.db.WithContext(ctx).Select("id", "email").Where("id IN ?", ids).Find(&users).Error; err != nil {
		return nil, err
	}
	for _, u := range users {
		out[u.Id] = u.Email
	}
	return out, nil
}

// RemoveMember ends an active membership as removed; an ended one keeps its
// timestamp and reason. A membership still open in a program past its
// scheduled end gets that end and program_ended instead (ADR-123 Decision 6).
func (s *AdminStore) RemoveMember(ctx context.Context, id int64, now func() time.Time) (beta.Member, error) {
	var out beta.Member
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		at := now()
		var m sqlitex.BetaMembership
		if err := tx.First(&m, id).Error; errors.Is(err, gorm.ErrRecordNotFound) {
			return beta.ErrNotFound
		} else if err != nil {
			return err
		}
		if m.EndedAt == nil {
			p, err := s.program(tx, m.ProgramId)
			if err != nil {
				return err
			}
			ms, reason := at.UnixMilli(), beta.EndReasonRemoved
			if end := endedAtMs(p, at); end != nil {
				ms, reason = *end, beta.EndReasonProgramEnded
			}
			if err := tx.Model(&sqlitex.BetaMembership{}).Where("id = ?", id).
				Updates(map[string]any{"ended_at": ms, "end_reason": reason}).Error; err != nil {
				return err
			}
			m.EndedAt, m.EndReason = &ms, &reason
		}
		out = memberOf(m, "")
		return nil
	})
	return out, err
}

func (s *AdminStore) SetProgramArchived(ctx context.Context, id int64, archived bool, now func() time.Time) (beta.Program, error) {
	return s.changeProgram(ctx, id, now, func(tx *gorm.DB, p *sqlitex.BetaProgram, at time.Time) error {
		if archived {
			if err := beta.ValidateArchive(msPtr(p.EndedAt), msPtr(p.EndsAt), at); err != nil {
				return err
			}
		}
		if archived == (p.ArchivedAt != nil) {
			return nil
		}
		var stamp *int64
		if archived {
			ms := at.UnixMilli()
			stamp = &ms
		}
		if err := tx.Model(&sqlitex.BetaProgram{}).Where("id = ?", id).Update("archived_at", stamp).Error; err != nil {
			return err
		}
		p.ArchivedAt = stamp
		return nil
	})
}
