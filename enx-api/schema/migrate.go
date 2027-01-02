package schema

import (
	"enx-api/ecdict"
	zapLog "enx-api/platform/logger"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Migrate applies startup migrations to an open application database.
// Startup callers should run CheckBillingSchema before opening the database for writes.
func Migrate(db *gorm.DB) error {
	return migrate(db, authSubjectRename{})
}

func migrate(db *gorm.DB, rename authSubjectRename) error {
	// ADR-015 (2026-10-20 note §4): users.email and users.name are not
	// unique. A failure here stops startup before AutoMigrate touches users.
	if _, err := rebuildUsersWithoutProfileUniqueness(db); err != nil {
		return err
	}

	// ADR-036 / #1027: rename users.clerk_user_id to auth_subject before
	// AutoMigrate, which would otherwise add an empty auth_subject column next
	// to the old one and re-provision every existing user.
	if err := rename.run(db); err != nil {
		return err
	}

	// ADR-043: rebuild a case-sensitive words table (clearing words and
	// user_dicts) before AutoMigrate, which can't change a column's
	// collation and mangles the table when it tries.
	if err := migrateWordsEnglishNoCase(db); err != nil {
		zapLog.Errorf("failed to migrate words.english to COLLATE NOCASE: %v", err)
	}

	// Homelab/AWS DBs created by migrations/20251230_migrate_words_to_p2p.sql
	// embed "-- ..." comments inside CREATE TABLE. glebarez/sqlite AutoMigrate
	// rewrites that SQL into <table>__temp and fails ("incomplete input", or
	// "table <t>__temp has no column named 1"), which aborts the whole
	// AutoMigrate call -- so every model listed after the offending one
	// (Subscription, CreditAccount, ...) silently never gets created. Repair
	// the known offenders first. (words no longer needs this: the migration
	// above rebuilds any pre-ADR-043 words table, commented or not.)
	if err := repairUserDictsTableDDLIfNeeded(db); err != nil {
		zapLog.Errorf("failed to repair user_dicts table DDL: %v", err)
	}

	// #135: AutoMigrate never renames a column; it would add an empty known
	// next to already_acquainted. So the rename runs first.
	if err := renameUserDictsKnownColumn(db); err != nil {
		zapLog.Errorf("failed to rename user_dicts.already_acquainted to known: %v", err)
	}

	// Auto-migrate database schema
	zapLog.Info("running database auto-migration...")
	models := []any{&Word{}, &UserDict{}, &Session{}, &SyncState{}, &LookupEvent{},
		&ReaderDocument{}, &DailyStat{}, &StatsIngestLog{}, &Feedback{}, &SavedPage{},
		&UserPreference{}, &ActiveUsersDay{}, &ReferralCode{}, &Referral{}, &TrialGrant{},
		&User{}, &CreditAccount{}, &CreditTransaction{}, &DictionaryQuotaUsage{}, &AICandidate{},
		&AIEnglishDefinition{},
		&AnonymousDeviceUsage{}, &AnonymousLookupsDay{}, &ReviewState{}, &ReviewLog{},
		&BetaProgram{}, &BetaInviteLink{}, &BetaMembership{}, &BetaClaimRecord{}, &WelcomeDelivery{},
		&WeChatTrialGrant{}, &ReadingPosition{}, &PinnedSentence{}, &RegistrationAttempt{}, &RegistrationConsumption{},
		&DeletedLogtoSubject{}, &WeChatIdentityDisable{}, &WeChatIdentityBan{}}
	if err := db.AutoMigrate(models...); err != nil {
		return fmt.Errorf("auto-migrate database: %w", err)
	}
	// Add the association after creating users with its legacy startup model.
	identity := &WeChatTrialIdentity{}
	if !db.Migrator().HasColumn(identity, "WeChatTrialIdentityHMAC") {
		if err := db.Migrator().AddColumn(identity, "WeChatTrialIdentityHMAC"); err != nil {
			return fmt.Errorf("add WeChat trial identity HMAC: %w", err)
		}
	}
	zapLog.Info("database auto-migration completed successfully")

	// ADR-059 Decision 5: lookup_events replaced the per-day quota counter.
	// Pre-launch, so its rows are dropped, not migrated.
	if err := db.Migrator().DropTable("dictionary_lookup_quota"); err != nil {
		zapLog.Errorf("failed to drop dictionary_lookup_quota: %v", err)
	}

	// ADR-076 Decision 1: feedback replaced page_reports. Pre-launch, so its
	// rows are dropped, not migrated.
	if err := db.Migrator().DropTable("page_reports"); err != nil {
		zapLog.Errorf("failed to drop page_reports: %v", err)
	}

	// One-time data migration: existing users (created before email verification was added)
	// should be treated as already verified, so set their status to 'active'.
	if result := db.Model(&User{}).Where("status = ''").Update("status", "active"); result.Error != nil {
		zapLog.Errorf("failed to migrate existing user status: %v", result.Error)
	} else if result.RowsAffected > 0 {
		zapLog.Infof("migrated %d existing users to active status", result.RowsAffected)
	}

	// One-time data migration: reader_documents rows created before the
	// updated_at column existed land on its `default:0` (see ReaderDocument)
	// -- backfill them to created_at so they sort correctly in
	// reader.ReaderDocuments.ListDocuments (ORDER BY updated_at DESC) instead of all
	// bunching at the bottom.
	if result := db.Exec("UPDATE reader_documents SET updated_at = created_at WHERE updated_at = 0"); result.Error != nil {
		zapLog.Errorf("failed to backfill reader_documents.updated_at: %v", result.Error)
	} else if result.RowsAffected > 0 {
		zapLog.Infof("backfilled updated_at for %d existing reader_documents rows", result.RowsAffected)
	}

	if err := cleanCachedEcdictPhonetics(db); err != nil {
		zapLog.Errorf("failed to repair cached ECDICT phonetics: %v", err)
	}
	return InitializeBillingSchema(db)
}

// cleanCachedEcdictPhonetics applies ecdict.CleanPhonetic to the words rows
// cached before that repair existed, which still carry ECDICT's corrupted
// long schwa (`ju:ni'v\\:sәli`). Only rows containing a backslash are read,
// so once they are repaired this is a single query that finds nothing.
func cleanCachedEcdictPhonetics(db *gorm.DB) error {
	var rows []Word
	if err := db.Select("id", "pronunciation").
		Where("instr(pronunciation, ?) > 0", `\`).Find(&rows).Error; err != nil {
		return err
	}
	fixed := 0
	for _, w := range rows {
		clean := ecdict.CleanPhonetic(*w.Pronunciation)
		if clean == *w.Pronunciation {
			continue
		}
		if err := db.Model(&Word{}).Where("id = ?", w.Id).
			UpdateColumn("pronunciation", clean).Error; err != nil {
			return err
		}
		fixed++
	}
	if fixed > 0 {
		zapLog.Infof("repaired the ECDICT phonetic of %d cached words", fixed)
	}
	return nil
}

// repairUserDictsTableDDLIfNeeded rebuilds user_dicts without the inline "--"
// field comments its original migration embedded. Same failure mode as
// repairWordsTableDDLIfNeeded: glebarez AutoMigrate mis-parses the commented
// DDL when it rebuilds the table ("table user_dicts__temp has no column named
// 1"), which aborts AutoMigrate before the billing models are reached.
func repairUserDictsTableDDLIfNeeded(db *gorm.DB) error {
	var createSQL string
	if err := db.Raw(`SELECT sql FROM sqlite_master WHERE type='table' AND name='user_dicts'`).Scan(&createSQL).Error; err != nil {
		return err
	}
	if createSQL == "" || !strings.Contains(createSQL, "--") {
		return nil
	}

	zapLog.Info("repairing user_dicts table DDL (strip inline SQL comments for AutoMigrate)")
	return db.Transaction(func(tx *gorm.DB) error {
		steps := []string{
			`CREATE TABLE user_dicts__clean (
				user_id TEXT NOT NULL,
				word_id TEXT NOT NULL,
				query_count INTEGER DEFAULT 0,
				known INTEGER DEFAULT 0,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (user_id, word_id)
			)`,
			`INSERT INTO user_dicts__clean (user_id, word_id, query_count, known, created_at, updated_at)
			 SELECT user_id, word_id,
			        COALESCE(query_count, 0),
			        COALESCE(already_acquainted, 0),
			        COALESCE(created_at, updated_at, 0),
			        COALESCE(updated_at, created_at, 0)
			 FROM user_dicts`,
			`DROP TABLE user_dicts`,
			`ALTER TABLE user_dicts__clean RENAME TO user_dicts`,
			`CREATE INDEX IF NOT EXISTS idx_user_dicts_user_id ON user_dicts(user_id)`,
			`CREATE INDEX IF NOT EXISTS idx_user_dicts_word_id ON user_dicts(word_id)`,
			`CREATE INDEX IF NOT EXISTS idx_user_dicts_updated_at ON user_dicts(updated_at)`,
		}
		for _, step := range steps {
			if err := tx.Exec(step).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

// renameUserDictsKnownColumn renames user_dicts.already_acquainted to known
// in place (#135). The 0/1 values stay as they are: GORM reads them as a bool.
// A fresh database, or one already renamed, is left untouched.
func renameUserDictsKnownColumn(db *gorm.DB) error {
	if !db.Migrator().HasColumn("user_dicts", "already_acquainted") {
		return nil
	}
	zapLog.Info("renaming user_dicts.already_acquainted to known")
	return db.Exec(`ALTER TABLE user_dicts RENAME COLUMN already_acquainted TO known`).Error
}

// wordsEnglishNoCase recognises a words table whose english column already
// has ADR-043's COLLATE NOCASE.
var wordsEnglishNoCase = regexp.MustCompile("(?i)`?english`?[^,]*COLLATE NOCASE")

// migrateWordsEnglishNoCase moves a words table from before ADR-043
// (case-sensitive english) to the case-insensitive unique one. SQLite can't
// change a column's collation in place, and case-variant rows ("US", "us")
// would violate the new unique index, so -- as decided in ADR-043 -- it
// clears words and user_dicts (the only table referencing words.id) and
// drops words; AutoMigrate then recreates it from the Word model. Every
// other table is left alone. This only ever touches the application
// database: ECDICT is a separate, read-only file. A fresh database, or one
// already migrated, is left untouched.
func migrateWordsEnglishNoCase(db *gorm.DB) error {
	var ddl string
	if err := db.Raw(`SELECT sql FROM sqlite_master WHERE type='table' AND name='words'`).Scan(&ddl).Error; err != nil {
		return err
	}
	if ddl == "" || wordsEnglishNoCase.MatchString(ddl) {
		return nil
	}

	var words, reviews int64
	db.Raw(`SELECT count(*) FROM words`).Scan(&words)
	if db.Migrator().HasTable("user_dicts") {
		db.Raw(`SELECT count(*) FROM user_dicts`).Scan(&reviews)
	}
	zapLog.Warnf("ADR-043: rebuilding words with english COLLATE NOCASE; clearing %d words and %d user_dicts rows", words, reviews)

	return db.Transaction(func(tx *gorm.DB) error {
		if tx.Migrator().HasTable("user_dicts") {
			if err := tx.Exec(`DELETE FROM user_dicts`).Error; err != nil {
				return err
			}
		}
		// Dropping the table drops its indexes, idx_words_english_lower too.
		return tx.Exec(`DROP TABLE words`).Error
	})
}

// CheckBillingSchema inspects an existing database read-only before startup writes.
func CheckBillingSchema(path string) error {
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	// A URI path must use slashes and start with one: C:\db becomes /C:/db.
	abs = filepath.ToSlash(abs)
	if !strings.HasPrefix(abs, "/") {
		abs = "/" + abs
	}
	u := url.URL{Scheme: "file", Path: abs, RawQuery: "mode=ro"}
	db, err := gorm.Open(sqlite.Open(u.String()), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		return fmt.Errorf("inspect billing schema: %w", err)
	}
	raw, err := db.DB()
	if err != nil {
		return err
	}
	defer func() { _ = raw.Close() }()

	var tables int64
	if err := db.Raw("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").Scan(&tables).Error; err != nil {
		return err
	}
	if tables == 0 {
		return nil
	}
	unsupported := func(reason string) error {
		return fmt.Errorf("unsupported billing schema: %s; initialize a fresh database or deploy a compatible binary", reason)
	}
	for _, version := range billingMigrationVersions {
		done, err := migrationApplied(db, version)
		if err != nil {
			return unsupported(err.Error())
		}
		if !done {
			return unsupported("missing version " + version)
		}
	}
	var versions []string
	if err := db.Raw("SELECT version FROM schema_migrations").Scan(&versions).Error; err != nil {
		return unsupported(err.Error())
	}
	for _, version := range versions {
		known := version == "297-legacy-provenance-backfill-v1"
		for _, supported := range billingMigrationVersions {
			known = known || version == supported
		}
		if !known {
			return unsupported("unknown version " + version)
		}
	}
	required := map[string]string{
		"users":                     "id,accepted_subscription_id,billing_version",
		"subscriptions":             "stripe_subscription_id,user_id,stripe_customer_id,status,plan,price_id,current_period_end,cancel_at_period_end,cancel_at,pending_update,has_schedule,classification,version,conflict_reason,conflict_with_subscription_id,conflict_discovered_at,conflict_status,conflict_resolver_id,conflict_resolved_at,conflict_notes,support_message,support_at,conflict_alert_state,support_alert_state,created_at,updated_at",
		"stripe_customers":          "stripe_customer_id,user_id,created_at",
		"credit_accounts":           "user_id,pool_grant_id,subscription_balance,topup_balance,period_end",
		"credit_transactions":       "id,user_id,grant_kind,stripe_invoice_id,stripe_subscription_id,period_start,period_end,from_tier,tier,purchased,applied,without_period,provenance_reason",
		"stripe_webhook_deliveries": "id,received_at,stripe_account_id,livemode,event_id,event_type,event_created,api_version,payload",
		"stripe_webhook_events":     "stripe_account_id,livemode,event_id,type,created,api_version,first_delivery_id,first_received_at,subscription_id,customer_id,checkout_session_id,invoice_id,payment_intent_id,charge_id,status,attempts,last_error,first_wait_at,next_attempt_at,completed_at,claim_token,claim_expires_at,alert_state,updated_at",
		"account_deletion_gates":    "user_id,state,started_at,deleted_at,updated_at",
		"account_deletion_attempts": "user_id,owner,lease_until,phase,reset_trial",
	}
	for _, alert := range []struct{ table, prefix string }{{"stripe_webhook_events", "alert"}, {"subscriptions", "conflict_alert"}, {"subscriptions", "support_alert"}} {
		for _, suffix := range []string{"attempts", "last_error", "next_attempt_at", "sent_at", "claim_token", "claim_expires_at"} {
			required[alert.table] += "," + alert.prefix + "_" + suffix
		}
	}
	for table, columns := range required {
		rows, err := db.Raw("SELECT " + columns + " FROM " + table + " LIMIT 0").Rows()
		if err != nil {
			return unsupported(table + ": " + err.Error())
		}
		if err := rows.Close(); err != nil {
			return err
		}
	}
	for table, want := range map[string]string{
		"users": "id", "subscriptions": "stripe_subscription_id", "stripe_customers": "stripe_customer_id",
		"stripe_webhook_events": "stripe_account_id,livemode,event_id", "stripe_webhook_deliveries": "id",
		"credit_accounts": "user_id", "credit_transactions": "id", "account_deletion_gates": "user_id", "account_deletion_attempts": "user_id",
	} {
		cols, err := tableColumns(db, table)
		if err != nil {
			return unsupported(err.Error())
		}
		sort.Slice(cols, func(i, j int) bool { return cols[i].Pk < cols[j].Pk })
		var pk []string
		for _, c := range cols {
			if c.Pk > 0 {
				pk = append(pk, strings.ToLower(c.Name))
			}
		}
		if strings.Join(pk, ",") != want {
			return unsupported(table + " has an unsupported primary key")
		}
	}
	var indexSQL string
	if err := db.Raw("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name='credit_transactions' AND name='idx_credit_transactions_subscription_invoice'").Scan(&indexSQL).Error; err != nil {
		return unsupported(err.Error())
	}
	if normalizeSchemaSQL(indexSQL) != normalizeSchemaSQL(subscriptionInvoiceIndexDDL) {
		return unsupported("invalid subscription invoice unique index")
	}
	for _, index := range []string{"idx_credit_transactions_subscription_invoice", "idx_credit_transactions_subscription_period"} {
		if !db.Migrator().HasIndex("credit_transactions", index) {
			return unsupported("missing index " + index)
		}
	}
	return nil
}

// normalizeSchemaSQL ignores identifier quoting and formatting while preserving
// case-sensitive string literals in the supported index predicate.
func normalizeSchemaSQL(sql string) string {
	quoted := false
	return strings.Map(func(r rune) rune {
		if r == '\'' {
			quoted = !quoted
			return r
		}
		if quoted {
			return r
		}
		if unicode.IsSpace(r) || strings.ContainsRune("`\"[]", r) {
			return -1
		}
		return unicode.ToLower(r)
	}, sql)
}
