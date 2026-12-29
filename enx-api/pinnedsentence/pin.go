package pinnedsentence

import "context"

type Anchor struct {
	Sentence      string   `json:"sentence"`
	Before        *string  `json:"before"`
	After         *string  `json:"after"`
	Offset        *float64 `json:"offset"`
	ArticleLength *float64 `json:"articleLength"`
	SourceURL     string   `json:"sourceUrl"`
	Title         *string  `json:"title"`
	OccurredAt    *float64 `json:"occurredAt"`
}

type Create struct {
	RequestID string `json:"requestId"`
	BookKey   string `json:"bookKey"`
	Anchor    Anchor `json:"anchor"`
}

type Pin struct {
	ID      string `json:"id"`
	BookKey string `json:"bookKey"`
	Anchor  Anchor `json:"anchor"`
}

type Store interface {
	Create(context.Context, string, Create) (Pin, error)
	List(context.Context, string) ([]Pin, error)
}
