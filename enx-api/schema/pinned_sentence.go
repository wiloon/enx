package schema

type PinnedSentence struct {
	ID        string `gorm:"primaryKey"`
	UserID    string `gorm:"not null;uniqueIndex:idx_pin_request;index:idx_pin_book"`
	RequestID string `gorm:"not null;uniqueIndex:idx_pin_request"`
	BookKey   string `gorm:"not null;index:idx_pin_book"`
	Anchor    string `gorm:"not null"`
}
