package account

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"regexp"
	"strings"
)

// LogtoSubjectNamespace identifies a deleted Logto subject digest. The message
// is this token, a 0x00 separator, then each field as a 4-byte big-endian
// length and its raw bytes, so issuer and subject cannot be swapped or joined
// into another field. Identity denials do not use this namespace: they store
// OfWeChatUnionID, whose input is only the validated UnionID.
const LogtoSubjectNamespace = "logto-subject"

// EmailHMAC keys the trial grant record (ADR-062 Decision 3): HMAC-SHA256 of
// the trimmed, lower-cased email under a server-side key. Plain SHA-256 is
// not enough: emails are few enough to be guessed from a dictionary.
type EmailHMAC struct {
	key []byte
}

func NewEmailHMAC(key string) EmailHMAC { return EmailHMAC{key: []byte(key)} }

// Configured reports whether a key is set.
func (h EmailHMAC) Configured() bool { return len(h.key) > 0 }

// Of returns the hex HMAC of email; "" when the email is blank or no key is
// set, which the trial grant treats as "cannot check, do not grant".
func (h EmailHMAC) Of(email string) string {
	return h.digest(strings.ToLower(strings.TrimSpace(email)))
}

var wechatUnionID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// OfWeChatUnionID hashes the opaque identifier as issued by Logto's trusted claim producer.
func (h EmailHMAC) OfWeChatUnionID(id string) string {
	if !wechatUnionID.MatchString(id) {
		return ""
	}
	return h.digest(id)
}

func (h EmailHMAC) digest(value string) string {
	if value == "" || !h.Configured() {
		return ""
	}
	mac := hmac.New(sha256.New, h.key)
	mac.Write([]byte(value))
	return hex.EncodeToString(mac.Sum(nil))
}

// AdmissionDigest is the stable HMAC-SHA256 of a namespaced admission record
// under the same key as trial identities (ACCOUNT_EMAIL_HMAC_KEY). It returns
// "" when the key, the namespace or any field is empty, which writers treat
// as "do not write".
func (h EmailHMAC) AdmissionDigest(namespace string, fields ...string) string {
	if namespace == "" || !h.Configured() {
		return ""
	}
	for _, field := range fields {
		if field == "" {
			return ""
		}
	}
	mac := hmac.New(sha256.New, h.key)
	mac.Write([]byte(namespace))
	mac.Write([]byte{0})
	var length [4]byte
	for _, field := range fields {
		binary.BigEndian.PutUint32(length[:], uint32(len(field)))
		mac.Write(length[:])
		mac.Write([]byte(field))
	}
	return hex.EncodeToString(mac.Sum(nil))
}
