package httpapi_test

import (
	"fmt"
	"strings"
	"testing"

	"enx-api/utils/sqlitex"
)

func TestWelcomeEmailStatesTheJoinCreditsExpiry(t *testing.T) {
	for _, tc := range []struct {
		name         string
		days         int64
		want, absent string
	}{
		{"never", 0, "These credits never expire.", "valid for"},
		{"days", 30, "These credits are valid for 30 days after you join.", "These credits never expire."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resend := newFakeResend(t)
			e := welcomeEnv(t, resend, resendCfg(), enabled(telegram))
			if err := e.db.Model(&sqlitex.BetaProgram{}).Where("1 = 1").Update("join_credits_expiry_days", tc.days).Error; err != nil {
				t.Fatal(err)
			}
			if code, body, _ := e.do(t, "POST", "/beta/invites/tok/claim", "u1"); code != 200 {
				t.Fatalf("claim = %d %v", code, body)
			}
			reqs := resend.requests()
			if len(reqs) != 1 {
				t.Fatalf("requests = %d, want 1", len(reqs))
			}
			text := fmt.Sprint(reqs[0]["html"], reqs[0]["text"])
			if !strings.Contains(text, tc.want) || strings.Contains(text, tc.absent) {
				t.Errorf("email must contain %q and not %q:\n%s", tc.want, tc.absent, text)
			}
		})
	}
}
