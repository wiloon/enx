//go:build integration

package server

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"enx-api/account"
	accountadapters "enx-api/account/adapters"
	"enx-api/config"
	"enx-api/platform/clerktest"
	"enx-api/utils/sqlitex"

	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

func newAdmissionFixture(t *testing.T) *registrationFixture {
	t.Helper()
	return newRegistrationFixtureIssuer(t, "logto", config.ProvisioningLegacy, clerktest.ES384IssuerURL)
}

func admissionGuards(f *registrationFixture) *accountadapters.Guards {
	return accountadapters.NewGuards(f.db, account.NewEmailHMAC(f.cfg.Account.EmailHMACKey.Reveal()), time.Now)
}

func (f *registrationFixture) identityEvidence(subject, unionID string) string {
	f.t.Helper()
	binding := f.start()
	return f.evidence(binding, f.complete(binding, account.VerifiedRegistrationIdentity{Subject: subject, WeChatUnionID: unionID}))
}

func TestAdmissionGuardsSignInAndRedemption(t *testing.T) {
	t.Run("deleted subject", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject = "deleted-subject"
		evidence := f.identityEvidence(subject, "deleted-union")
		if err := admissionGuards(f).RecordDeletedSubject(context.Background(), f.cfg.OIDC.Issuer, subject); err != nil {
			t.Fatal(err)
		}
		token := signLogtoTrialToken(t, f.issuer, subject, "deleted-union")
		status, body := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		if status != http.StatusUnauthorized || body["error"] != "token revoked" {
			t.Fatalf("sign-in = %d %v", status, body)
		}
		status, body = f.requestRedemption(f.url, "logto", evidence)
		assertRegistrationFailure(t, status, body, http.StatusForbidden, "registration_evidence_invalid")
		assertAdmissionUntouched(t, f.db, 0, 0)
	})

	t.Run("redemption SQL trace omits the evidence", func(t *testing.T) {
		f := newAdmissionFixture(t)
		evidence := f.identityEvidence("trace-subject", "trace-union")
		f.logs.Reset()
		f.redeem(evidence)
		traces := f.logs.String()
		if !strings.Contains(traces, "FROM `registration_attempts` WHERE") || strings.Contains(traces, evidence) {
			t.Fatal("redemption SQL trace missing or contains the evidence")
		}
	})

	t.Run("other issuer", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject = "other-issuer"
		if err := admissionGuards(f).RecordDeletedSubject(context.Background(), "https://other.example/oidc", subject); err != nil {
			t.Fatal(err)
		}
		token := signLogtoTrialToken(t, f.issuer, subject, "other-union")
		status, body := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		if status != http.StatusOK || body["id"] == "" {
			t.Fatalf("sign-in = %d %v", status, body)
		}
	})

	t.Run("disable and enable", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject, unionID = "disabled-subject", "disabled-union"
		evidence := f.identityEvidence(subject, unionID)
		guards := admissionGuards(f)
		if err := guards.DisableIdentity(context.Background(), unionID); err != nil {
			t.Fatal(err)
		}
		assertAdmissionDenied(t, f, subject, unionID, evidence, "account_disabled")
		if err := guards.EnableIdentity(context.Background(), unionID); err != nil {
			t.Fatal(err)
		}
		id, _ := assertAdmissionSignedIn(t, f, signLogtoTrialToken(t, f.issuer, subject, unionID))
		if got := f.redeem(evidence); got != id {
			t.Fatalf("enabled redemption = %s, want %s", got, id)
		}
	})

	t.Run("ban survives enable", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const unionID = "banned-union"
		guards := admissionGuards(f)
		if err := guards.BanIdentity(context.Background(), unionID); err != nil || guards.EnableIdentity(context.Background(), unionID) != nil {
			t.Fatal("ban or enable")
		}
		for _, subject := range []string{"banned-subject", "banned-other"} {
			evidence := f.identityEvidence(subject, unionID)
			assertAdmissionDenied(t, f, subject, unionID, evidence, "account_disabled")
		}
		deletionCount(t, f.db, "SELECT count(*) FROM wechat_identity_bans", 1)
	})

	t.Run("missing identity", func(t *testing.T) {
		f := newAdmissionFixture(t)
		for _, unionID := range []any{nil, "bad value"} {
			token := signLogtoTrialToken(t, f.issuer, "missing-identity", unionID)
			status, body := doJSON(t, http.MethodGet, f.url+"/api/me", token)
			assertProvisioningFailure(t, status, body, http.StatusForbidden, "wechat_identity_required")
		}
		for _, unionID := range []string{"", "bad value"} {
			evidence := f.identityEvidence("missing-redeem", unionID)
			status, body := f.requestRedemption(f.url, "logto", evidence)
			assertRegistrationFailure(t, status, body, http.StatusForbidden, "wechat_identity_required")
		}
		assertAdmissionUntouched(t, f.db, 0, 0)
	})

	t.Run("stored association", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject, unionID = "stored-subject", "stored-union"
		token := signLogtoTrialToken(t, f.issuer, subject, unionID)
		id, _ := assertAdmissionSignedIn(t, f, token)
		status, billing := doJSON(t, http.MethodGet, f.url+"/api/billing/me", token)
		if status != http.StatusOK || billing["credits"].(map[string]any)["trialBalance"] != float64(f.cfg.Credits.Trial.Amount) {
			t.Fatalf("trial = %d %v", status, billing)
		}
		for _, claim := range []any{nil, "bad value", "other-union"} {
			later := signLogtoTrialToken(t, f.issuer, subject, claim)
			status, again := doJSON(t, http.MethodGet, f.url+"/api/me", later)
			if status != http.StatusOK || again["id"] != id {
				t.Fatalf("claim %v = %d %v", claim, status, again)
			}
		}
		want := account.NewEmailHMAC(f.cfg.Account.EmailHMACKey.Reveal()).OfWeChatUnionID(unionID)
		got, err := accountadapters.NewUsers(f.db).WeChatTrialIdentityHMAC(context.Background(), id)
		if err != nil || got == nil || *got != want {
			t.Fatalf("association = %v, %v", got, err)
		}
	})

	t.Run("redemption with a stored association", func(t *testing.T) {
		for _, claim := range []string{"", "bad value"} {
			f := newAdmissionFixture(t)
			const subject, unionID = "stored-redeemer", "stored-redeemer-union"
			id, _ := assertAdmissionSignedIn(t, f, signLogtoTrialToken(t, f.issuer, subject, unionID))
			before := admissionState(t, f.db)
			if got := f.redeem(f.identityEvidence(subject, claim)); got != id {
				t.Fatalf("claim %q redemption = %s, want %s", claim, got, id)
			}
			before.Consumptions++
			assertAdmissionState(t, f.db, before)
		}
	})

	t.Run("consumed evidence retried after a denial", func(t *testing.T) {
		const subject, unionID = "retry-subject", "retry-union"
		for name, tc := range map[string]struct {
			deny func(*registrationFixture) error
			code string
		}{
			"disabled": {func(f *registrationFixture) error {
				return admissionGuards(f).DisableIdentity(context.Background(), unionID)
			}, "account_disabled"},
			"banned": {func(f *registrationFixture) error {
				return admissionGuards(f).BanIdentity(context.Background(), unionID)
			}, "account_disabled"},
			"deleted subject": {func(f *registrationFixture) error {
				return admissionGuards(f).RecordDeletedSubject(context.Background(), f.cfg.OIDC.Issuer, subject)
			}, "registration_evidence_invalid"},
		} {
			t.Run(name, func(t *testing.T) {
				f := newAdmissionFixture(t)
				evidence := f.identityEvidence(subject, unionID)
				f.redeem(evidence)
				before := admissionState(t, f.db)
				if err := tc.deny(f); err != nil {
					t.Fatal(err)
				}
				status, body := f.requestRedemption(f.url, "logto", evidence)
				assertRegistrationFailure(t, status, body, http.StatusForbidden, tc.code)
				assertAdmissionState(t, f.db, before)
			})
		}
	})

	t.Run("denied stored association", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject = "stored-denied"
		id, _ := assertAdmissionSignedIn(t, f, signLogtoToken(t, f.issuer, subject, jwt.MapClaims{"name": "Original", "wechat_unionid": "denied-stored"}))
		evidence := f.identityEvidence(subject, "valid-other")
		before := admissionState(t, f.db)
		if err := admissionGuards(f).BanIdentity(context.Background(), "denied-stored"); err != nil {
			t.Fatal(err)
		}
		token := signLogtoToken(t, f.issuer, subject, jwt.MapClaims{"name": "Mutated", "wechat_unionid": "valid-other"})
		status, body := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		assertProvisioningFailure(t, status, body, http.StatusForbidden, "account_disabled")
		status, body = f.requestRedemption(f.url, "logto", evidence)
		assertRegistrationFailure(t, status, body, http.StatusForbidden, "account_disabled")
		assertStoredName(t, f.db, id, "Original")
		assertAdmissionState(t, f.db, before)
	})

	t.Run("unassociated credits", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject = "unassociated-subject"
		if err := f.db.Exec("INSERT INTO users (id, auth_subject, email, name, status) VALUES ('unassociated-user', ?, 'unassociated@example.com', 'Kept', 'active')", subject).Error; err != nil {
			t.Fatal(err)
		}
		if err := f.db.Create(&sqlitex.CreditAccount{UserId: "unassociated-user", TopupBalance: 25}).Error; err != nil {
			t.Fatal(err)
		}
		evidence := f.identityEvidence(subject, "")
		token := signLogtoTrialToken(t, f.issuer, subject, nil)
		status, body := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		assertProvisioningFailure(t, status, body, http.StatusForbidden, "wechat_identity_required")
		status, body = f.requestRedemption(f.url, "logto", evidence)
		assertRegistrationFailure(t, status, body, http.StatusForbidden, "wechat_identity_required")
		var topup int64
		assertStoredName(t, f.db, "unassociated-user", "Kept")
		if err := f.db.Raw("SELECT topup_balance FROM credit_accounts WHERE user_id = 'unassociated-user'").Row().Scan(&topup); err != nil || topup != 25 {
			t.Fatalf("topup = %d, %v", topup, err)
		}
		hmac, err := accountadapters.NewUsers(f.db).WeChatTrialIdentityHMAC(context.Background(), "unassociated-user")
		if err != nil || hmac != nil {
			t.Fatalf("association = %v, %v", hmac, err)
		}
		deletionCount(t, f.db, "SELECT count(*) FROM registration_consumptions", 0)
	})

	t.Run("denied token union", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject = "either-subject"
		id, _ := assertAdmissionSignedIn(t, f, signLogtoToken(t, f.issuer, subject, jwt.MapClaims{"name": "Original", "wechat_unionid": "either-stored"}))
		if err := admissionGuards(f).BanIdentity(context.Background(), "either-token"); err != nil {
			t.Fatal(err)
		}
		denied := signLogtoToken(t, f.issuer, subject, jwt.MapClaims{"name": "Mutated", "wechat_unionid": "either-token"})
		status, body := doJSON(t, http.MethodGet, f.url+"/api/me", denied)
		assertProvisioningFailure(t, status, body, http.StatusForbidden, "account_disabled")
		assertStoredName(t, f.db, id, "Original")
	})

	t.Run("read failure", func(t *testing.T) {
		f := newAdmissionFixture(t)
		id, _ := assertAdmissionSignedIn(t, f, signLogtoToken(t, f.issuer, "read-subject", jwt.MapClaims{"name": "Original", "wechat_unionid": "read-union"}))
		if err := f.db.Migrator().DropTable("deleted_logto_subjects"); err != nil {
			t.Fatal(err)
		}
		changed := signLogtoToken(t, f.issuer, "read-subject", jwt.MapClaims{"name": "Mutated", "wechat_unionid": "read-union"})
		status, body := doJSON(t, http.MethodGet, f.url+"/api/me", changed)
		if status != http.StatusInternalServerError || body["error"] != "internal server error" {
			t.Fatalf("sign-in = %d %v", status, body)
		}
		evidence := f.identityEvidence("read-other", "read-other-union")
		status, body = f.requestRedemption(f.url, "logto", evidence)
		assertRegistrationFailure(t, status, body, http.StatusInternalServerError, "internal_error")
		assertStoredName(t, f.db, id, "Original")
		deletionCount(t, f.db, "SELECT count(*) FROM users", 1)
		deletionCount(t, f.db, "SELECT count(*) FROM registration_consumptions", 0)
	})

	// Each route gets its own fixture, and the deletion lands after the route's
	// early check, just before its writer transaction begins.
	t.Run("sign-in creation race", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject = "race-subject"
		armDeletedSubject(t, f.db, f.cfg.OIDC.Issuer, subject)
		token := signLogtoTrialToken(t, f.issuer, subject, "race-union")
		status, body := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		if status != http.StatusUnauthorized || body["error"] != "token revoked" {
			t.Fatalf("sign-in = %d %v", status, body)
		}
		deletionCount(t, f.db, "SELECT count(*) FROM deleted_logto_subjects", 1)
		assertAdmissionUntouched(t, f.db, 0, 0)
	})

	t.Run("redemption creation race", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject = "race-subject"
		evidence := f.identityEvidence(subject, "race-union")
		armDeletedSubject(t, f.db, f.cfg.OIDC.Issuer, subject)
		status, body := f.requestRedemption(f.url, "logto", evidence)
		assertRegistrationFailure(t, status, body, http.StatusForbidden, "registration_evidence_invalid")
		deletionCount(t, f.db, "SELECT count(*) FROM deleted_logto_subjects", 1)
		assertAdmissionUntouched(t, f.db, 0, 0)
	})

	t.Run("ordinary deletion keeps the grant", func(t *testing.T) {
		f := newAdmissionFixture(t)
		code := wechatInviteCode(t, f.url, f.issuer)
		const unionID = "deleted-account-union"
		token := signLogtoTrialToken(t, f.issuer, "deleted-account", unionID)
		status, me := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		if status != http.StatusOK {
			t.Fatalf("provision = %d %v", status, me)
		}
		status, body := doJSONBody(t, http.MethodDelete, f.url+"/api/me", token, map[string]string{"confirmation": "DELETE"})
		if status != http.StatusOK {
			t.Fatalf("delete = %d %v", status, body)
		}
		deletionCount(t, f.db, "SELECT count(*) FROM deleted_logto_subjects", 0)
		deletionCount(t, f.db, "SELECT count(*) FROM wechat_identity_bans", 0)
		deletionCount(t, f.db, "SELECT count(*) FROM wechat_trial_grants", 2)
		evidence := f.identityEvidence("replacement-account", unionID)
		id := f.redeem(evidence)
		status, billing := doJSON(t, http.MethodGet, f.url+"/api/billing/me", signLogtoTrialToken(t, f.issuer, "replacement-account", unionID))
		if status != http.StatusOK || billing["id"] == me["id"] || billing["credits"].(map[string]any)["trialBalance"] != float64(0) {
			t.Fatalf("replacement = %d %v", status, billing)
		}
		assertWeChatClaim(t, f.url, signLogtoTrialToken(t, f.issuer, "replacement-account", unionID), code, 0)
		if me["id"] == id {
			t.Fatal("replacement reused the deleted account")
		}
		deletionCount(t, f.db, "SELECT count(*) FROM deleted_logto_subjects", 0)
		deletionCount(t, f.db, "SELECT count(*) FROM wechat_trial_grants", 2)
	})
}

func assertAdmissionSignedIn(t *testing.T, f *registrationFixture, token string) (string, map[string]any) {
	t.Helper()
	status, me := doJSON(t, http.MethodGet, f.url+"/api/me", token)
	id, _ := me["id"].(string)
	if status != http.StatusOK || id == "" {
		t.Fatalf("sign-in = %d %v", status, me)
	}
	return id, me
}

func assertStoredName(t *testing.T, db *gorm.DB, id, want string) {
	t.Helper()
	var name string
	if err := db.Raw("SELECT name FROM users WHERE id = ?", id).Row().Scan(&name); err != nil || name != want {
		t.Fatalf("name = %s, %v", name, err)
	}
}

func assertAdmissionDenied(t *testing.T, f *registrationFixture, subject, unionID, evidence, code string) {
	t.Helper()
	token := signLogtoTrialToken(t, f.issuer, subject, unionID)
	status, body := doJSON(t, http.MethodGet, f.url+"/api/me", token)
	assertProvisioningFailure(t, status, body, http.StatusForbidden, code)
	status, body = f.requestRedemption(f.url, "logto", evidence)
	assertRegistrationFailure(t, status, body, http.StatusForbidden, code)
	deletionCount(t, f.db, "SELECT count(*) FROM users WHERE auth_subject = '"+subject+"'", 0)
	deletionCount(t, f.db, "SELECT count(*) FROM registration_consumptions", 0)
}

func assertAdmissionUntouched(t *testing.T, db *gorm.DB, users, consumptions int) {
	t.Helper()
	deletionCount(t, db, "SELECT count(*) FROM users", users)
	deletionCount(t, db, "SELECT count(*) FROM registration_consumptions", consumptions)
	deletionCount(t, db, "SELECT count(*) FROM wechat_trial_grants", 0)
	deletionCount(t, db, "SELECT count(*) FROM credit_accounts", 0)
}

// admissionRows is the account, reward and consumption state an admission
// decision may change.
type admissionRows struct {
	Users, Consumptions, Grants, TrialBalance, TopupBalance int
	Profiles                                                string
}

func admissionState(t *testing.T, db *gorm.DB) admissionRows {
	t.Helper()
	var got admissionRows
	if err := db.Raw(`SELECT
		(SELECT count(*) FROM users) AS users,
		(SELECT count(*) FROM registration_consumptions) AS consumptions,
		(SELECT count(*) FROM wechat_trial_grants) AS grants,
		(SELECT coalesce(sum(trial_balance), 0) FROM credit_accounts) AS trial_balance,
		(SELECT coalesce(sum(topup_balance), 0) FROM credit_accounts) AS topup_balance,
		(SELECT group_concat(id || ':' || name || ':' || email) FROM users) AS profiles`).Scan(&got).Error; err != nil {
		t.Fatal(err)
	}
	return got
}

func assertAdmissionState(t *testing.T, db *gorm.DB, want admissionRows) {
	t.Helper()
	if got := admissionState(t, db); got != want {
		t.Fatalf("state = %+v, want %+v", got, want)
	}
}

func armDeletedSubject(t *testing.T, db *gorm.DB, issuer, subject string) {
	t.Helper()
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	digest := account.NewEmailHMAC("test-hmac").AdmissionDigest(account.LogtoSubjectNamespace, issuer, subject)
	pool := &registrationBeginObserver{DB: sqlDB, beforeBegin: func() {
		if _, err := sqlDB.Exec(`INSERT OR IGNORE INTO deleted_logto_subjects (digest, recorded_at) VALUES (?, ?)`, digest, time.Now().Unix()); err != nil {
			t.Errorf("insert deleted subject: %v", err)
		}
	}}
	db.ConnPool, db.Statement.ConnPool = pool, pool
}
