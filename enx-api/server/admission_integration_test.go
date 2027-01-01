//go:build integration

package server

import (
	"context"
	"net/http"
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
		token := signLogtoTrialToken(t, f.issuer, subject, unionID)
		status, me := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		id, _ := me["id"].(string)
		if status != http.StatusOK || id == "" {
			t.Fatalf("enabled sign-in = %d %v", status, me)
		}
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
		status, me := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		id, _ := me["id"].(string)
		if status != http.StatusOK || id == "" {
			t.Fatalf("provision = %d %v", status, me)
		}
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
		var name string
		var topup int64
		if err := f.db.Raw("SELECT name FROM users WHERE id = 'unassociated-user'").Row().Scan(&name); err != nil || name != "Kept" {
			t.Fatalf("name = %s, %v", name, err)
		}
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
		token := signLogtoToken(t, f.issuer, subject, jwt.MapClaims{"name": "Original", "wechat_unionid": "either-stored"})
		status, me := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		id, _ := me["id"].(string)
		if status != http.StatusOK || id == "" {
			t.Fatalf("provision = %d %v", status, me)
		}
		if err := admissionGuards(f).BanIdentity(context.Background(), "either-token"); err != nil {
			t.Fatal(err)
		}
		denied := signLogtoToken(t, f.issuer, subject, jwt.MapClaims{"name": "Mutated", "wechat_unionid": "either-token"})
		status, body := doJSON(t, http.MethodGet, f.url+"/api/me", denied)
		assertProvisioningFailure(t, status, body, http.StatusForbidden, "account_disabled")
		var name string
		if err := f.db.Raw("SELECT name FROM users WHERE id = ?", id).Row().Scan(&name); err != nil || name != "Original" {
			t.Fatalf("name = %s, %v", name, err)
		}
	})

	t.Run("read failure", func(t *testing.T) {
		f := newAdmissionFixture(t)
		token := signLogtoToken(t, f.issuer, "read-subject", jwt.MapClaims{"name": "Original", "wechat_unionid": "read-union"})
		status, me := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		id, _ := me["id"].(string)
		if status != http.StatusOK || id == "" {
			t.Fatalf("provision = %d %v", status, me)
		}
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
		var name string
		if err := f.db.Raw("SELECT name FROM users WHERE id = ?", id).Row().Scan(&name); err != nil || name != "Original" {
			t.Fatalf("name = %s, %v", name, err)
		}
		deletionCount(t, f.db, "SELECT count(*) FROM users", 1)
		deletionCount(t, f.db, "SELECT count(*) FROM registration_consumptions", 0)
	})

	t.Run("creation race", func(t *testing.T) {
		f := newAdmissionFixture(t)
		const subject, unionID = "race-subject", "race-union"
		evidence := f.identityEvidence(subject, unionID)
		armDeletedSubject(t, f.db, f.cfg.OIDC.Issuer, subject)
		token := signLogtoTrialToken(t, f.issuer, subject, unionID)
		status, body := doJSON(t, http.MethodGet, f.url+"/api/me", token)
		if status != http.StatusUnauthorized || body["error"] != "token revoked" {
			t.Fatalf("sign-in = %d %v", status, body)
		}
		assertAdmissionUntouched(t, f.db, 0, 0)
		status, body = f.requestRedemption(f.url, "logto", evidence)
		assertRegistrationFailure(t, status, body, http.StatusForbidden, "registration_evidence_invalid")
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
