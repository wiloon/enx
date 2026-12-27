package schema

// WelcomeDelivery holds a frozen provider request and its delivery state.
type WelcomeDelivery struct {
	Key            string `gorm:"primaryKey"`
	Kind           string `gorm:"not null;index"`
	UserID         string `gorm:"not null;index"`
	Payload        []byte `gorm:"not null"`
	FirstAttemptAt *int64
	ReservedUntil  *int64
	AcceptedAt     *int64
}

func (WelcomeDelivery) TableName() string { return "welcome_deliveries" }
