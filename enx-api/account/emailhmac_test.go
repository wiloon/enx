package account

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"testing"
)

func TestEmailHMACIgnoresCaseAndSurroundingSpace(t *testing.T) {
	h := NewEmailHMAC("k")
	want := h.Of("alice@example.com")
	for _, email := range []string{"Alice@Example.com", "  alice@example.com\t", "ALICE@EXAMPLE.COM "} {
		if got := h.Of(email); got != want {
			t.Errorf("Of(%q) = %q, want %q", email, got, want)
		}
	}
}

func TestEmailHMACIsKeyedSHA256OfTheNormalizedEmail(t *testing.T) {
	mac := hmac.New(sha256.New, []byte("k"))
	mac.Write([]byte("alice@example.com"))
	want := hex.EncodeToString(mac.Sum(nil))
	if got := NewEmailHMAC("k").Of(" Alice@example.com"); got != want {
		t.Fatalf("Of = %q, want %q", got, want)
	}
	if NewEmailHMAC("other").Of("alice@example.com") == want {
		t.Fatal("a different key must give a different HMAC")
	}
}

func TestEmailHMACOfAnEmptyEmailIsEmpty(t *testing.T) {
	if got := NewEmailHMAC("k").Of("   "); got != "" {
		t.Fatalf("Of(blank) = %q, want empty", got)
	}
}

func TestEmailHMACWithoutAKeyIsEmpty(t *testing.T) {
	h := NewEmailHMAC("")
	if h.Configured() {
		t.Fatal("an empty key must not count as configured")
	}
	if got := h.Of("alice@example.com"); got != "" {
		t.Fatalf("Of without a key = %q, want empty", got)
	}
}

func TestAdmissionDigestUsesFixedNamespacedVectors(t *testing.T) {
	// Independent HMAC-SHA256 of namespace || 0x00 || uint32be(len) || field, for each field.
	const issuer, subject = "https://logto.example/oidc", "user-1"
	if got := NewEmailHMAC("test-hmac").AdmissionDigest(LogtoSubjectNamespace, issuer, subject); got != "c192e203d04e70000eff40fba0daeaa288e5568d4cb8a3c0676adefa0680b91f" {
		t.Fatalf("digest = %s", got)
	}
	if got := NewEmailHMAC("k").AdmissionDigest(LogtoSubjectNamespace, "https://issuer.example", "sub"); got != "f945d7e675c6f429b18d457453a46068087eecb590509331283b45aafa2904c6" {
		t.Fatalf("second vector = %s", got)
	}
	swapped := NewEmailHMAC("k").AdmissionDigest(LogtoSubjectNamespace, "sub", "https://issuer.example")
	if swapped == "" || swapped == "f945d7e675c6f429b18d457453a46068087eecb590509331283b45aafa2904c6" {
		t.Fatalf("swapped fields must be a different digest, got %s", swapped)
	}
	h := NewEmailHMAC("k")
	for _, fields := range [][]string{{"", "sub"}, {"https://issuer.example", ""}, {"", ""}} {
		if got := h.AdmissionDigest(LogtoSubjectNamespace, fields...); got != "" {
			t.Fatalf("AdmissionDigest(%q) = %s, want empty", fields, got)
		}
	}
	if NewEmailHMAC("").AdmissionDigest(LogtoSubjectNamespace, issuer, subject) != "" || h.AdmissionDigest("", issuer, subject) != "" {
		t.Fatal("a missing key or namespace must not produce a digest")
	}
}
