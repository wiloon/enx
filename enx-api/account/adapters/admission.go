package adapters

import (
	"context"
	"time"

	"enx-api/account"
	"enx-api/schema"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Guards stores deleted Logto subjects and WeChat identity denials.
// Rows hold keyed digests only. Writers that need a key fail before SQL.
type Guards struct {
	db   *gorm.DB
	hash account.EmailHMAC
	now  func() time.Time
}

// NewGuards stores admission rows on db. now defaults to time.Now.
func NewGuards(db *gorm.DB, hash account.EmailHMAC, now func() time.Time) *Guards {
	if now == nil {
		now = time.Now
	}
	return &Guards{db: db, hash: hash, now: now}
}

// Open binds the reader to db, which may be a transaction. Writers stay on the pool.
func (g *Guards) Open(db *gorm.DB) account.GuardReader {
	if g == nil {
		return nil
	}
	next := *g
	next.db = db
	return &next
}

// RecordDeletedSubject stores the keyed digest of issuer and subject.
// A repeat call keeps the first recorded_at. An empty key or field writes nothing.
func (g *Guards) RecordDeletedSubject(ctx context.Context, issuer, subject string) error {
	if !g.hash.Configured() {
		return account.ErrAdmissionKey
	}
	digest := g.hash.AdmissionDigest(account.LogtoSubjectNamespace, issuer, subject)
	if digest == "" {
		return account.ErrAdmissionIdentity
	}
	return g.insert(ctx, &schema.DeletedLogtoSubject{Digest: digest, RecordedAt: g.now().Unix()})
}

// DisableIdentity records a temporary denial of the validated UnionID.
func (g *Guards) DisableIdentity(ctx context.Context, unionID string) error {
	return g.insertIdentity(ctx, unionID, func(hmac string, at int64) error {
		return g.insert(ctx, &schema.WeChatIdentityDisable{IdentityHMAC: hmac, RecordedAt: at})
	})
}

// BanIdentity records a permanent denial of the validated UnionID.
func (g *Guards) BanIdentity(ctx context.Context, unionID string) error {
	return g.insertIdentity(ctx, unionID, func(hmac string, at int64) error {
		return g.insert(ctx, &schema.WeChatIdentityBan{IdentityHMAC: hmac, RecordedAt: at})
	})
}

// EnableIdentity removes only the temporary disable. A missing row succeeds,
// and a permanent ban stays in place.
func (g *Guards) EnableIdentity(ctx context.Context, unionID string) error {
	if !g.hash.Configured() {
		return account.ErrAdmissionKey
	}
	hmac := g.hash.OfWeChatUnionID(unionID)
	if hmac == "" {
		return account.ErrAdmissionIdentity
	}
	return g.db.WithContext(ctx).Where("identity_hmac = ?", hmac).Delete(&schema.WeChatIdentityDisable{}).Error
}

func (g *Guards) SubjectDeleted(ctx context.Context, issuer, subject string) (bool, error) {
	digest := g.hash.AdmissionDigest(account.LogtoSubjectNamespace, issuer, subject)
	if digest == "" {
		return false, nil
	}
	return g.exists(ctx, &schema.DeletedLogtoSubject{}, "digest = ?", digest)
}

func (g *Guards) IdentityDenied(ctx context.Context, identityHMAC string) (bool, error) {
	if identityHMAC == "" {
		return false, nil
	}
	disabled, err := g.exists(ctx, &schema.WeChatIdentityDisable{}, "identity_hmac = ?", identityHMAC)
	if err != nil || disabled {
		return disabled, err
	}
	return g.exists(ctx, &schema.WeChatIdentityBan{}, "identity_hmac = ?", identityHMAC)
}

func (g *Guards) insertIdentity(ctx context.Context, unionID string, insert func(string, int64) error) error {
	if !g.hash.Configured() {
		return account.ErrAdmissionKey
	}
	hmac := g.hash.OfWeChatUnionID(unionID)
	if hmac == "" {
		return account.ErrAdmissionIdentity
	}
	return insert(hmac, g.now().Unix())
}

func (g *Guards) insert(ctx context.Context, row any) error {
	return g.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(row).Error
}

func (g *Guards) exists(ctx context.Context, model any, query string, arg any) (bool, error) {
	var count int64
	err := g.db.WithContext(ctx).Model(model).Where(query, arg).Count(&count).Error
	if err != nil {
		return false, err
	}
	return count > 0, nil
}
