package main

import (
	"testing"

	"enx-api/config"
	"enx-api/schema"
	sqlitextest "enx-api/schema/schematest"
)

func TestWeChatStartupSkipsEmailTrialBackfill(t *testing.T) {
	db := sqlitextest.Open(t)
	if err := db.Create(&schema.User{Id: "existing", AuthSubject: "subject", Email: "user@example.com"}).Error; err != nil {
		t.Fatal(err)
	}
	cfg := config.Default()
	cfg.AuthProvider = "logto"
	cfg.Account.EmailHMACKey = "test-hmac"
	backfillTrialGrants(cfg)
	var count int64
	if err := db.Model(&schema.TrialGrant{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("email trial records after WeChat startup: %d, %v", count, err)
	}
}
