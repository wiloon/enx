package account

import (
	"context"
	"errors"
	"fmt"
)

// ErrAdmissionKey means a writer was asked to record a guard without
// ACCOUNT_EMAIL_HMAC_KEY. It writes nothing. A missing key does not fail a
// read: no record can exist.
var ErrAdmissionKey = errors.New("account: admission guard key is not configured")

// ErrAdmissionIdentity means the issuer, subject or UnionID cannot be stored.
// Writers return it instead of inserting a row.
var ErrAdmissionIdentity = errors.New("account: admission identity is invalid")

// ErrAdmissionRead means a guard table could not be read. Callers return 500
// and leave account state unchanged.
var ErrAdmissionRead = errors.New("account: admission guard read failed")

// ErrDeletedSubject means this verified issuer and subject were deleted.
var ErrDeletedSubject = errors.New("account: logto subject deleted")

// ErrIdentityDenied means the WeChat identity is temporarily disabled or permanently banned.
var ErrIdentityDenied = errors.New("account: wechat identity denied")

// ErrWeChatIdentityRequired means WeChat mode has neither a valid token UnionID
// nor a stored association.
var ErrWeChatIdentityRequired = errors.New("account: verified wechat identity required")

// GuardReader is the durable admission record as sign-in and redemption see it.
// SubjectDeleted reports the keyed digest of the verified issuer and subject.
// IdentityDenied reports the validated UnionID HMAC used by trial history.
type GuardReader interface {
	SubjectDeleted(ctx context.Context, issuer, subject string) (bool, error)
	IdentityDenied(ctx context.Context, identityHMAC string) (bool, error)
}

// AdmissionInput is one verified sign-in or redemption. StoredHMAC is the
// account's saved UnionID HMAC when Existing is true. UnionID is the raw claim.
type AdmissionInput struct {
	Issuer, Subject, UnionID, StoredHMAC string
	Existing                             bool
}

// Admission is the guard shared by Logto sign-in and registration redemption.
// A nil Read leaves the caller on its previous path. Clerk passes the zero value.
type Admission struct {
	WeChat bool
	Hash   EmailHMAC
	Read   GuardReader
}

// Decide applies the admission rule. A deleted subject wins over a missing or
// denied WeChat identity. Outside WeChat mode the UnionID rules are skipped.
// A nil reader allows the request. A read error is ErrAdmissionRead.
func Decide(ctx context.Context, wechat bool, hash EmailHMAC, read GuardReader, in AdmissionInput) error {
	if read == nil {
		return nil
	}
	deleted, err := read.SubjectDeleted(ctx, in.Issuer, in.Subject)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrAdmissionRead, err)
	}
	if deleted {
		return ErrDeletedSubject
	}
	if !wechat {
		return nil
	}
	token := hash.OfWeChatUnionID(in.UnionID)
	if token == "" && (!in.Existing || in.StoredHMAC == "") {
		return ErrWeChatIdentityRequired
	}
	seen := make(map[string]struct{}, 2)
	for _, id := range []string{token, in.StoredHMAC} {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		denied, err := read.IdentityDenied(ctx, id)
		if err != nil {
			return fmt.Errorf("%w: %w", ErrAdmissionRead, err)
		}
		if denied {
			return ErrIdentityDenied
		}
	}
	return nil
}

type guardRecheckKey struct{}

// GuardRecheck repeats Decide on the transaction that is about to create the account.
type GuardRecheck func(context.Context, GuardReader) error

// WithGuardRecheck returns a context the user insert consults before it writes.
func WithGuardRecheck(ctx context.Context, fn GuardRecheck) context.Context {
	if fn == nil {
		return ctx
	}
	return context.WithValue(ctx, guardRecheckKey{}, fn)
}

// RecheckGuard runs the create-time check. A missing function or reader allows the insert.
func RecheckGuard(ctx context.Context, read GuardReader) error {
	fn, _ := ctx.Value(guardRecheckKey{}).(GuardRecheck)
	if fn == nil || read == nil {
		return nil
	}
	return fn(ctx, read)
}
