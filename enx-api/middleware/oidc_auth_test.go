package middleware

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"enx-api/account"
	"enx-api/platform/clerktest"
	"enx-api/schema"
	"enx-api/utils/sqlitex"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
)

func es384Config(i *clerktest.ES384Issuer) ClerkConfig {
	return ClerkConfig{
		Issuer:                   clerktest.ES384IssuerURL,
		JWKSURL:                  i.JWKSURL,
		AuthorizedParties:        []string{"logto-app"},
		AllowedSigningAlgorithms: []string{"ES384"},
	}
}

// serveClerkMe sends GET /api/me with the bearer token through ClerkAuth to
// handler.
func serveClerkMe(cfg ClerkConfig, token string, handler gin.HandlerFunc) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(ClerkAuth(cfg, testSignIn(), nil))
	r.GET("/api/me", handler)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, meRequest("Bearer "+token))
	return w
}

// protectedStatus sends token through the middleware in front of a protected
// route and returns the status the client sees.
func protectedStatus(t *testing.T, cfg ClerkConfig, token string) (int, *httptest.ResponseRecorder) {
	t.Helper()
	w := serveClerkMe(cfg, token, func(c *gin.Context) {
		sub, _ := c.Get("auth_subject")
		c.JSON(http.StatusOK, gin.H{"sub": sub})
	})
	return w.Code, w
}

func TestOIDCAuth_ES384TokenNeedsES384Configured(t *testing.T) {
	newUsersDB(t)
	iss := clerktest.NewES384Issuer(t)
	token := iss.Sign(t, jwt.MapClaims{"sub": "logto_1", "email": "a@example.com"})

	if code, w := protectedStatus(t, es384Config(iss), token); code != http.StatusOK {
		t.Fatalf("ES384 configured: status %d body %s, want 200", code, w.Body.String())
	}

	rsOnly := es384Config(iss)
	rsOnly.AllowedSigningAlgorithms = []string{"RS256"}
	if code, _ := protectedStatus(t, rsOnly, token); code != http.StatusUnauthorized {
		t.Fatalf("RS256 only: status %d, want 401", code)
	}
}

func TestOIDCAuth_RemappedClaimsReachTheRouteAndTheStoredProfile(t *testing.T) {
	newUsersDB(t)
	iss := clerktest.NewES384Issuer(t)
	cfg := es384Config(iss)
	cfg.SubjectClaim = "uid"
	cfg.EmailClaim = "mail"
	cfg.NameClaim = "display"
	cfg.ImageURLClaim = "pic"
	token := iss.Sign(t, jwt.MapClaims{
		"sub": "ignored", "uid": "logto_2", "mail": "b@example.com", "display": "Bee", "pic": "https://img.example/b.png",
	})

	code, w := protectedStatus(t, cfg, token)
	if code != http.StatusOK {
		t.Fatalf("status %d body %s, want 200", code, w.Body.String())
	}
	var body map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	if body["sub"] != "logto_2" {
		t.Errorf("route subject = %v, want logto_2", body["sub"])
	}
	var u schema.User
	if err := sqlitex.DB.First(&u, "auth_subject = ?", "logto_2").Error; err != nil {
		t.Fatalf("stored user: %v", err)
	}
	if u.Email != "b@example.com" || u.Name != "Bee" || u.AvatarUrl != "https://img.example/b.png" {
		t.Errorf("stored profile %+v", u)
	}
}

func TestOIDCAuth_MissingSubjectClaimIsRefused(t *testing.T) {
	newUsersDB(t)
	iss := clerktest.NewES384Issuer(t)
	cfg := es384Config(iss)
	cfg.SubjectClaim = "uid"
	token := iss.Sign(t, jwt.MapClaims{"sub": "only-sub", "email": "c@example.com"})
	if code, _ := protectedStatus(t, cfg, token); code != http.StatusUnauthorized {
		t.Fatalf("status %d, want 401", code)
	}
}

func TestOIDCAuth_ConfiguredAudienceMustMatch(t *testing.T) {
	newUsersDB(t)
	iss := clerktest.NewES384Issuer(t)
	cfg := es384Config(iss)
	cfg.Audience = "https://api.enx.example"

	for name, tc := range map[string]struct {
		aud  any
		want int
	}{
		"matching":      {"https://api.enx.example", http.StatusOK},
		"among several": {[]string{"other", "https://api.enx.example"}, http.StatusOK},
		"other":         {"https://elsewhere.example", http.StatusUnauthorized},
		"absent":        {nil, http.StatusUnauthorized},
	} {
		t.Run(name, func(t *testing.T) {
			claims := jwt.MapClaims{"sub": "aud_" + name, "email": "d@example.com"}
			if tc.aud != nil {
				claims["aud"] = tc.aud
			}
			if code, _ := protectedStatus(t, cfg, iss.Sign(t, claims)); code != tc.want {
				t.Errorf("status %d, want %d", code, tc.want)
			}
		})
	}

	// No configured audience: the check is skipped, as for Clerk.
	if code, _ := protectedStatus(t, es384Config(iss), iss.Sign(t, jwt.MapClaims{"sub": "aud_free", "email": "e@example.com", "aud": "anything"})); code != http.StatusOK {
		t.Errorf("no audience configured: status %d, want 200", code)
	}
}

func TestOIDCAuth_PartyClaimRejectsUnlistedValueAndAllowsAbsent(t *testing.T) {
	newUsersDB(t)
	iss := clerktest.NewES384Issuer(t)
	cfg := es384Config(iss)
	cfg.AuthorizedPartyClaim = "client_id"

	for name, tc := range map[string]struct {
		claim any
		want  int
	}{
		"listed":     {"logto-app", http.StatusOK},
		"unlisted":   {"someone-else", http.StatusUnauthorized},
		"absent":     {nil, http.StatusOK},
		"empty":      {"", http.StatusOK},
		"non-string": {42, http.StatusOK},
	} {
		t.Run(name, func(t *testing.T) {
			claims := jwt.MapClaims{"sub": "party_" + name, "email": "f@example.com", "azp": "ignored-by-config"}
			if tc.claim != nil {
				claims["client_id"] = tc.claim
			}
			line := authLogLine(t, cfg, "Bearer "+iss.Sign(t, claims))
			if line["status"] != tc.want {
				t.Errorf("status %v, want %d", line["status"], tc.want)
			}
			if tc.want == http.StatusUnauthorized &&
				(line["auth_rejected"] != "unauthorized_party" || line["azp"] != tc.claim) {
				t.Errorf("line = %+v, want auth_rejected=unauthorized_party and azp=%q", line, tc.claim)
			}
		})
	}
}

func TestOIDCAuth_RejectsSignedPayloadWithTrailingData(t *testing.T) {
	newUsersDB(t)
	iss := clerktest.NewES384Issuer(t)
	cfg := es384Config(iss)
	cfg.ReadTokenIssuedAt = true
	payload := fmt.Sprintf(`{"iss":%q,"sub":"logto_1","email":"a@example.com","exp":%d}`, cfg.Issuer, time.Now().Add(time.Hour).Unix())
	for _, suffix := range []string{"", " {}", " invalid"} {
		want := http.StatusUnauthorized
		if suffix == "" {
			want = http.StatusOK
		}
		if code, w := protectedStatus(t, cfg, iss.SignPayload(t, payload+suffix)); code != want {
			t.Errorf("payload suffix %q: status = %d body=%s, want %d", suffix, code, w.Body.String(), want)
		}
	}
}

func TestOIDCAuth_FloorsIssuedAtAndReturns401ForRevokedToken(t *testing.T) {
	iss := clerktest.NewES384Issuer(t)
	cfg := es384Config(iss)
	cfg.ReadTokenIssuedAt = true

	cases := []struct {
		name    string
		iat     any
		wantNil bool
		wantSec int64
	}{
		{"integer", int64(1700000100), false, 1700000100},
		{"fractional floored", 1700000100.9, false, 1700000100},
		{"high precision fractional floored", json.Number("1700000100.999999999"), false, 1700000100},
		{"scientific notation floored", json.Number("1.700000100999999999e9"), false, 1700000100},
		{"absent", nil, true, 0},
		{"string malformed", "1700000100", true, 0},
		{"bool malformed", true, true, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotProfile account.AuthProfile
			signIn := func(_ context.Context, _ string, p account.AuthProfile) (account.User, error) {
				gotProfile = p
				return account.User{}, account.ErrTokenRevoked
			}
			gin.SetMode(gin.TestMode)
			r := gin.New()
			obs := &recordedAuth{}
			r.Use(ClerkAuth(cfg, signIn, obs))
			r.GET("/api/me", func(c *gin.Context) { c.Status(http.StatusOK) })

			token := iss.Sign(t, jwt.MapClaims{"sub": "logto_iat", "iat": tc.iat})
			w := httptest.NewRecorder()
			r.ServeHTTP(w, meRequest("Bearer "+token))

			if w.Code != http.StatusUnauthorized {
				t.Fatalf("status = %d body=%s, want 401", w.Code, w.Body.String())
			}
			if len(obs.outcomes) != 1 || obs.outcomes[0] != "token_revoked" {
				t.Fatalf("outcomes = %v, want [token_revoked]", obs.outcomes)
			}
			if tc.wantNil {
				if gotProfile.TokenIssuedAt != nil {
					t.Fatalf("TokenIssuedAt = %d, want nil", *gotProfile.TokenIssuedAt)
				}
			} else if gotProfile.TokenIssuedAt == nil || *gotProfile.TokenIssuedAt != tc.wantSec {
				t.Fatalf("TokenIssuedAt = %v, want %d", gotProfile.TokenIssuedAt, tc.wantSec)
			}
		})
	}
}
