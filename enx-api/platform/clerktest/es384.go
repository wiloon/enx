package clerktest

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const ES384IssuerURL = "https://logto.example/oidc"

// ES384Issuer is a JWKS server publishing one ES384 key, standing in for the
// Logto deployment of ADR-036.
type ES384Issuer struct {
	key     *ecdsa.PrivateKey
	JWKSURL string
}

func NewES384Issuer(t *testing.T) *ES384Issuer {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	enc := base64.RawURLEncoding.EncodeToString
	body, err := json.Marshal(map[string]any{"keys": []map[string]string{{
		"kty": "EC", "crv": "P-384", "kid": "es-kid", "use": "sig", "alg": "ES384",
		"x": enc(key.X.FillBytes(make([]byte, 48))),
		"y": enc(key.Y.FillBytes(make([]byte, 48))),
	}}})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return &ES384Issuer{key: key, JWKSURL: srv.URL}
}

func (i *ES384Issuer) Sign(t *testing.T, claims jwt.MapClaims) string {
	t.Helper()
	now := time.Now()
	if _, ok := claims["iss"]; !ok {
		claims["iss"] = ES384IssuerURL
	}
	if _, ok := claims["iat"]; !ok {
		claims["iat"] = now.Unix()
	} else if claims["iat"] == nil {
		delete(claims, "iat")
	}
	if _, ok := claims["exp"]; !ok {
		claims["exp"] = now.Add(time.Hour).Unix()
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodES384, claims)
	tok.Header["kid"] = "es-kid"
	s, err := tok.SignedString(i.key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// SignPayload signs the exact payload bytes for tests of JWT payload validation.
func (i *ES384Issuer) SignPayload(t *testing.T, payload string) string {
	t.Helper()
	enc := base64.RawURLEncoding.EncodeToString
	input := enc([]byte(`{"alg":"ES384","kid":"es-kid"}`)) + "." + enc([]byte(payload))
	signature, err := jwt.SigningMethodES384.Sign(input, i.key)
	if err != nil {
		t.Fatal(err)
	}
	return input + "." + enc(signature)
}
