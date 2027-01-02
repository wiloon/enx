package sqlitex

import (
	"enx-api/schema"

	"gorm.io/gorm"
)

// These names keep existing billing migration callers source-compatible.
type SubscriptionOwnershipResult = schema.SubscriptionOwnershipResult

const (
	WebhookReceiptsVersion       = schema.WebhookReceiptsVersion
	SubscriptionOwnershipVersion = schema.SubscriptionOwnershipVersion
	CreditProvenanceVersion      = schema.CreditProvenanceVersion
	DeletionGatesVersion         = schema.DeletionGatesVersion
	DeletionAttemptsVersion      = schema.DeletionAttemptsVersion
)

func CheckBillingSchema(path string) error {
	return schema.CheckBillingSchema(path)
}

func BillingMigrationVersions() []string {
	return schema.BillingMigrationVersions()
}

func InitializeBillingSchema(db *gorm.DB) error {
	return schema.InitializeBillingSchema(db)
}

func MigrateSubscriptionOwnership(db *gorm.DB) (SubscriptionOwnershipResult, error) {
	return schema.MigrateSubscriptionOwnership(db)
}

func MigrateDeletionAttempts(db *gorm.DB) error {
	return schema.MigrateDeletionAttempts(db)
}

func MigrateWebhookReceipts(db *gorm.DB) (bool, error) {
	return schema.MigrateWebhookReceipts(db)
}

func MigrateCreditProvenance(db *gorm.DB) (bool, error) {
	return schema.MigrateCreditProvenance(db)
}

func MigrateDeletionGates(db *gorm.DB) (bool, error) {
	return schema.MigrateDeletionGates(db)
}
