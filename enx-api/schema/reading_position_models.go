package schema

// ReadingPosition stores the latest reading anchor for a book (ADR-175).
type ReadingPosition struct {
	UserID     string  `gorm:"primaryKey;not null"`
	BookKey    string  `gorm:"primaryKey;not null"`
	Anchor     string  `gorm:"not null"`
	OccurredAt float64 `gorm:"not null"`
	Recency    int64   `gorm:"not null"`
}

func (ReadingPosition) TableName() string {
	return "reading_positions"
}
