package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"testing"
	"time"

	"enx-api/utils/sqlitex"

	"gorm.io/gorm"
)

// previewGET calls the public preview, with an Authorization header when
// token is set, and returns the status, Cache-Control and decoded body.
func previewGET(t *testing.T, base, linkToken, token string) (int, string, map[string]any) {
	t.Helper()
	header := http.Header{}
	if token != "" {
		header.Set("Authorization", "Bearer "+token)
	}
	url := base + "/api/beta/invite-previews/" + linkToken
	resp, err := http.DefaultClient.Do(&http.Request{Method: http.MethodGet, Header: header, URL: mustParseURL(t, url)})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("body %q: %v", raw, err)
	}
	return resp.StatusCode, resp.Header.Get("Cache-Control"), body
}

func mustParseURL(t *testing.T, raw string) *url.URL {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func sortedKeys(m map[string]any) string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return strings.Join(keys, ",")
}

// seedPreviewLink creates a program and one link on it and returns the token.
func seedPreviewLink(t *testing.T, db *gorm.DB, name string, program func(*sqlitex.BetaProgram), link func(*sqlitex.BetaInviteLink)) string {
	t.Helper()
	now := time.Now().UnixMilli()
	p := sqlitex.BetaProgram{Name: name, CreatedAt: now, JoinCredits: 250}
	if program != nil {
		program(&p)
	}
	if err := db.Create(&p).Error; err != nil {
		t.Fatal(err)
	}
	l := sqlitex.BetaInviteLink{ProgramId: p.Id, Token: "preview-" + name, MaxClaims: 3, CreatedAt: now}
	if link != nil {
		link(&l)
	}
	if err := db.Create(&l).Error; err != nil {
		t.Fatal(err)
	}
	return l.Token
}

// ADR-115 Decision 2 over the production router: the preview needs no
// sign-in, is never cached and decides only link-level states.
func TestE2E_BetaInvitePreviewStatesWithoutSignIn(t *testing.T) {
	base, _, _, db := adminDictEnvServed(t, noTrialConfig(), e2eServer)
	past, future := time.Now().Add(-time.Hour).UnixMilli(), time.Now().Add(time.Hour).UnixMilli()
	tokens := map[string]string{
		"claimable":     seedPreviewLink(t, db, "claimable", nil, nil),
		"program_ended": seedPreviewLink(t, db, "ended", func(p *sqlitex.BetaProgram) { p.EndedAt = &past }, nil),
		"unavailable":   seedPreviewLink(t, db, "nocredits", func(p *sqlitex.BetaProgram) { p.JoinCredits = 0 }, nil),
		"revoked":       seedPreviewLink(t, db, "revoked", nil, func(l *sqlitex.BetaInviteLink) { l.RevokedAt = &past }),
		"expired":       seedPreviewLink(t, db, "expired", nil, func(l *sqlitex.BetaInviteLink) { l.ExpiresAt = &past }),
		"full":          seedPreviewLink(t, db, "full", nil, func(l *sqlitex.BetaInviteLink) { l.ClaimCount = l.MaxClaims; l.ExpiresAt = &future }),
		"not_found":     "no-such-token",
	}
	for want, token := range tokens {
		code, cache, body := previewGET(t, base, token, "")
		if code != http.StatusOK || cache != "no-store" || body["state"] != want {
			t.Errorf("%s: status %d, Cache-Control %q, body %v", want, code, cache, body)
		}
	}
	_, _, body := previewGET(t, base, tokens["claimable"], "")
	if body["programName"] != "claimable" || body["credits"] != float64(250) {
		t.Errorf("claimable body = %v, want programName and credits 250", body)
	}
	if _, _, nf := previewGET(t, base, "no-such-token", ""); sortedKeys(nf) != "state" {
		t.Errorf("not_found keys = %q, want state only", sortedKeys(nf))
	}
}

func TestE2E_BetaInvitePreviewHidesRestrictionAndIgnoresWhoAsks(t *testing.T) {
	base, _, plainToken, db := adminDictEnvServed(t, noTrialConfig(), e2eServer)
	userID := signedInUserID(t, base, plainToken, nonAdminSub)
	open := seedPreviewLink(t, db, "open", nil, nil)
	restricted := seedPreviewLink(t, db, "restricted", nil, func(l *sqlitex.BetaInviteLink) {
		other := "someone-else@example.com"
		l.AllowedEmail = &other
	})

	_, _, want := previewGET(t, base, open, "")
	_, _, got := previewGET(t, base, restricted, "")
	if sortedKeys(got) != "credits,programName,state" || got["state"] != "claimable" || got["credits"] != want["credits"] {
		t.Fatalf("restricted body = %v, unrestricted %v", got, want)
	}

	// A member asking about their own program's link still gets the link state.
	var program sqlitex.BetaInviteLink
	if err := db.Where("token = ?", restricted).First(&program).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&sqlitex.BetaMembership{ProgramId: program.ProgramId, UserId: userID, InviteLinkId: program.Id, CreditsGranted: 250, StartedAt: time.Now().UnixMilli()}).Error; err != nil {
		t.Fatal(err)
	}
	code, _, signedIn := previewGET(t, base, restricted, plainToken)
	if code != http.StatusOK || sortedKeys(signedIn) != "credits,programName,state" || signedIn["state"] != "claimable" {
		t.Errorf("member's preview = %d %v, want the link-level claimable", code, signedIn)
	}
}

func TestE2E_BetaInvitePreviewWritesNothing(t *testing.T) {
	base, _, plainToken, db := adminDictEnvServed(t, noTrialConfig(), e2eServer)
	userID := signedInUserID(t, base, plainToken, nonAdminSub)
	token := seedPreviewLink(t, db, "readonly", nil, nil)

	counts := func() (claimCount, memberships, records int64) {
		var l sqlitex.BetaInviteLink
		if err := db.Where("token = ?", token).First(&l).Error; err != nil {
			t.Fatal(err)
		}
		db.Model(&sqlitex.BetaMembership{}).Count(&memberships)
		db.Model(&sqlitex.BetaClaimRecord{}).Count(&records)
		return l.ClaimCount, memberships, records
	}
	c0, m0, r0 := counts()
	for _, bearer := range []string{"", plainToken} {
		if code, _, body := previewGET(t, base, token, bearer); code != http.StatusOK || body["state"] != "claimable" {
			t.Fatalf("preview = %d %v", code, body)
		}
	}
	if c1, m1, r1 := counts(); c1 != c0 || m1 != m0 || r1 != r0 {
		t.Errorf("after preview claim_count %d→%d, memberships %d→%d, claim records %d→%d (user %s)", c0, c1, m0, m1, r0, r1, userID)
	}
}
