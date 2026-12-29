package pinnedsentence

import (
	"context"
	"errors"

	"enx-api/readinganchor"
)

const MaxPinsPerBook = 100

var (
	ErrRequestConflict    = errors.New("pinned sentence request conflicts with a saved pin")
	ErrAccountUnavailable = errors.New("account is unavailable for pin creation")
	ErrPinLimit           = errors.New("pinned sentence limit reached")
)

type Create struct {
	RequestID string               `json:"requestId"`
	BookKey   string               `json:"bookKey"`
	Anchor    readinganchor.Anchor `json:"anchor"`
}

type Pin struct {
	ID      string               `json:"id"`
	BookKey string               `json:"bookKey"`
	Anchor  readinganchor.Anchor `json:"anchor"`
}

type Store interface {
	Create(context.Context, string, Create) (Pin, error)
	List(context.Context, string) ([]Pin, error)
	Delete(context.Context, string, string) error
}
