package account

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
)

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
