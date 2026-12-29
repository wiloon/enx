package pinnedsentence

import (
	"context"
	"errors"
)

const MaxPinsPerBook = 100

var (
	ErrRequestConflict    = errors.New("pinned sentence request conflicts with a saved pin")
	ErrAccountUnavailable = errors.New("account is unavailable for pin creation")
	ErrPinLimit           = errors.New("pinned sentence limit reached")
)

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
	Delete(context.Context, string, string) error
}
