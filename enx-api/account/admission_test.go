package account

import (
	"context"
	"errors"
	"testing"
)

type fakeGuards struct {
	deleted bool
	denied  map[string]bool
	err     error
	lookups []string
}

func (f *fakeGuards) SubjectDeleted(context.Context, string, string) (bool, error) {
	if f.err != nil {
		return false, f.err
	}
	return f.deleted, nil
}

func (f *fakeGuards) IdentityDenied(_ context.Context, hmac string) (bool, error) {
	f.lookups = append(f.lookups, hmac)
	if f.err != nil {
		return false, f.err
	}
	return f.denied[hmac], nil
}

func TestDecideRejectsADeletedSubjectBeforeIdentityRules(t *testing.T) {
	guards := &fakeGuards{deleted: true, denied: map[string]bool{"banned": true}}
	err := Decide(context.Background(), true, NewEmailHMAC("k"), guards, AdmissionInput{
		Issuer: "https://logto.example/oidc", Subject: "user-1",
	})
	if !errors.Is(err, ErrDeletedSubject) || len(guards.lookups) != 0 {
		t.Fatalf("err = %v, identity lookups = %v", err, guards.lookups)
	}
}

func TestDecideRequiresAUnionIDOnlyForNewWeChatAccounts(t *testing.T) {
	hash := NewEmailHMAC("k")
	stored := hash.OfWeChatUnionID("stored-union")
	guards := &fakeGuards{}
	cases := []struct {
		name string
		in   AdmissionInput
		want error
	}{
		{"new missing", AdmissionInput{Issuer: "iss", Subject: "new"}, ErrWeChatIdentityRequired},
		{"new malformed", AdmissionInput{Issuer: "iss", Subject: "new", UnionID: "bad value"}, ErrWeChatIdentityRequired},
		{"existing neither", AdmissionInput{Issuer: "iss", Subject: "old", Existing: true}, ErrWeChatIdentityRequired},
		{"existing stored", AdmissionInput{Issuer: "iss", Subject: "old", Existing: true, StoredHMAC: stored}, nil},
		{"new valid", AdmissionInput{Issuer: "iss", Subject: "new", UnionID: "valid_union"}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := Decide(context.Background(), true, hash, guards, tc.in)
			if !errors.Is(err, tc.want) || (tc.want == nil && err != nil) {
				t.Fatalf("Decide = %v, want %v", err, tc.want)
			}
		})
	}
	if err := Decide(context.Background(), false, hash, guards, AdmissionInput{Issuer: "iss", Subject: "dev"}); err != nil {
		t.Fatalf("development or Clerk admission = %v", err)
	}
}

func TestDecideRejectsWhenEitherWeChatIdentityIsDenied(t *testing.T) {
	hash := NewEmailHMAC("k")
	token := hash.OfWeChatUnionID("token-union")
	stored := hash.OfWeChatUnionID("stored-union")
	for _, denied := range []string{token, stored} {
		guards := &fakeGuards{denied: map[string]bool{denied: true}}
		err := Decide(context.Background(), true, hash, guards, AdmissionInput{
			Issuer: "iss", Subject: "user", Existing: true, UnionID: "token-union", StoredHMAC: stored,
		})
		if !errors.Is(err, ErrIdentityDenied) {
			t.Fatalf("denied %s: %v", denied, err)
		}
	}
	guards := &fakeGuards{}
	if err := Decide(context.Background(), true, hash, guards, AdmissionInput{
		Issuer: "iss", Subject: "user", Existing: true, UnionID: "token-union", StoredHMAC: stored,
	}); err != nil {
		t.Fatalf("distinct undenied identities = %v", err)
	}
	if len(guards.lookups) != 2 {
		t.Fatalf("lookups = %v, want both identities", guards.lookups)
	}
}

func TestDecideIgnoresANilReader(t *testing.T) {
	if err := Decide(context.Background(), true, NewEmailHMAC("k"), nil, AdmissionInput{Subject: "user"}); err != nil {
		t.Fatal(err)
	}
}

func TestDecideReportsAGuardReadFailure(t *testing.T) {
	readErr := errors.New("sqlite busy")
	err := Decide(context.Background(), true, NewEmailHMAC("k"), &fakeGuards{err: readErr}, AdmissionInput{
		Issuer: "iss", Subject: "user", UnionID: "valid_union",
	})
	if !errors.Is(err, ErrAdmissionRead) || !errors.Is(err, readErr) {
		t.Fatalf("err = %v", err)
	}
}
