// Package reader implements storage for enx-ui Reader's pasted-text
// documents: a 20,000-character-per-document limit, a 7-day retention TTL,
// and a 50-document-per-user cap that evicts the oldest document on write.
// See docs/architecture/adr-022-enx-ui-reader-persistence-and-retention.md.
package reader

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"enx-api/reader/saving"
	sqlitex "enx-api/schema"
)

const retentionPeriod = saving.RetentionPeriod

// MaxContentLength is the per-document character limit (ADR-022 Option C),
// counted the way enx-ui's textarea counts it (see contentLength).
const MaxContentLength = saving.MaxContentLength

// ErrContentTooLong is returned when content exceeds MaxContentLength.
var ErrContentTooLong = saving.ErrContentTooLong

// ErrContentEmpty is returned when content is empty.
var ErrContentEmpty = saving.ErrContentEmpty

// MaxDocumentsPerUser is the per-user document cap (ADR-022 Option D). The
// oldest document is evicted on write once a user is at the cap.
const MaxDocumentsPerUser = saving.MaxDocumentsPerUser

// Document is a user's pasted-text reader document.
type Document = saving.Document

func documentFromRow(row sqlitex.ReaderDocument) *Document {
	return &Document{
		Version:   row.Version,
		ID:        row.ID,
		UserID:    row.UserID,
		Content:   row.Content,
		CreatedAt: time.UnixMilli(row.CreatedAt),
		UpdatedAt: time.UnixMilli(row.LastEditedAt),
		ExpiresAt: time.UnixMilli(row.ExpiresAt),
	}
}

// ReaderDocuments stores and serves Reader documents in the application
// database.
type ReaderDocuments struct {
	db *gorm.DB
}

// NewReaderDocuments returns the Reader documents held in db.
func NewReaderDocuments(db *gorm.DB) *ReaderDocuments {
	return &ReaderDocuments{db: db}
}

// CreateDocument stores content for userID and returns the created document,
// expiring retentionPeriod (7 days) after now.
func (r *ReaderDocuments) CreateDocument(ctx context.Context, userID, content string, now time.Time) (*Document, error) {
	if content == "" {
		return nil, ErrContentEmpty
	}
	if contentLength(content) > MaxContentLength {
		return nil, ErrContentTooLong
	}

	row := sqlitex.ReaderDocument{
		ID:           uuid.NewString(),
		UserID:       userID,
		Content:      content,
		CreatedAt:    now.UnixMilli(),
		LastEditedAt: now.UnixMilli(),
		ExpiresAt:    now.Add(retentionPeriod).UnixMilli(),
	}

	// Eviction and INSERT commit together: a failed INSERT must not cost the
	// user their oldest document (ADR-022 Addendum 3).
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := evictOldestIfAtCap(tx, userID); err != nil {
			return err
		}
		return tx.Create(&row).Error
	})
	if err != nil {
		return nil, err
	}

	return documentFromRow(row), nil
}

// DocumentSummary is the lightweight listing view of a Document.
type DocumentSummary struct {
	ID        string
	CreatedAt time.Time
	UpdatedAt time.Time
	// Preview is a whitespace-collapsed, length-capped prefix of Content, so
	// "My Documents" can show something more useful than a bare timestamp.
	Preview string
}

// ListDocuments returns userID's non-expired documents, most recently
// created-or-edited first: editing a document (UpdateDocument) counts as
// fresh activity and moves it back to the top.
func (r *ReaderDocuments) ListDocuments(ctx context.Context, userID string, now time.Time) ([]DocumentSummary, error) {
	var rows []sqlitex.ReaderDocument
	if err := r.db.WithContext(ctx).
		Where("user_id = ? AND expires_at > ?", userID, now.UnixMilli()).
		Order("updated_at DESC").
		Find(&rows).Error; err != nil {
		return nil, err
	}

	summaries := make([]DocumentSummary, len(rows))
	for i, row := range rows {
		summaries[i] = DocumentSummary{
			ID:        row.ID,
			CreatedAt: time.UnixMilli(row.CreatedAt),
			UpdatedAt: time.UnixMilli(row.LastEditedAt),
			Preview:   summarize(row.Content),
		}
	}
	return summaries, nil
}

// GetDocument returns userID's document id if it exists, belongs to userID,
// and has not expired. Otherwise it returns gorm.ErrRecordNotFound.
func (r *ReaderDocuments) GetDocument(ctx context.Context, userID, id string, now time.Time) (*Document, error) {
	var row sqlitex.ReaderDocument
	if err := r.db.WithContext(ctx).
		Where("id = ? AND user_id = ? AND expires_at > ?", id, userID, now.UnixMilli()).
		First(&row).Error; err != nil {
		return nil, err
	}

	return documentFromRow(row), nil
}

// UpdateDocument replaces userID's document id in place: new content, and the
// 7-day retention extended from now (an edit is fresh activity, so its clock
// restarts -- see ADR-022 addendum on in-place editing). Only a document
// that exists, belongs to userID, and has not already expired can be
// updated; otherwise this returns gorm.ErrRecordNotFound, same as
// GetDocument. Does not touch the MaxDocumentsPerUser cap: it isn't creating
// a new row.
func (r *ReaderDocuments) UpdateDocument(ctx context.Context, userID, id, content string, now time.Time) (*Document, error) {
	if content == "" {
		return nil, ErrContentEmpty
	}
	if contentLength(content) > MaxContentLength {
		return nil, ErrContentTooLong
	}

	var row sqlitex.ReaderDocument
	if err := r.db.WithContext(ctx).
		Where("id = ? AND user_id = ? AND expires_at > ?", id, userID, now.UnixMilli()).
		First(&row).Error; err != nil {
		return nil, err
	}

	row.Content = content
	row.LastEditedAt = now.UnixMilli()
	row.ExpiresAt = now.Add(retentionPeriod).UnixMilli()
	result := r.db.WithContext(ctx).Model(&sqlitex.ReaderDocument{}).
		Where("id = ? AND user_id = ? AND version = 0 AND expires_at > ?", id, userID, now.UnixMilli()).
		Updates(map[string]any{"content": row.Content, "updated_at": row.LastEditedAt, "expires_at": row.ExpiresAt})
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return nil, saving.ErrVersionConflict
	}

	return documentFromRow(row), nil
}

// DeleteDocument deletes userID's document id. It is a no-op if the document
// does not exist or does not belong to userID.
func (r *ReaderDocuments) DeleteDocument(ctx context.Context, userID, id string) error {
	return r.db.WithContext(ctx).
		Where("user_id = ?", userID).
		Delete(&sqlitex.ReaderDocument{}, "id = ?", id).Error
}

// PurgeExpired physically deletes every document across all users whose TTL
// has passed as of now, and returns how many rows were deleted. Called
// periodically by the cleanup goroutine (ADR-022 Option A1).
func (r *ReaderDocuments) PurgeExpired(ctx context.Context, now time.Time) (int64, error) {
	res := r.db.WithContext(ctx).
		Where("expires_at < ?", now.UnixMilli()).
		Delete(&sqlitex.ReaderDocument{})
	if res.Error != nil {
		return 0, res.Error
	}
	return res.RowsAffected, nil
}

// contentLength measures content in UTF-16 code units -- the unit of a
// JavaScript string's .length and a <textarea maxLength>, which is what
// enx-ui's counter shows and enforces. len() would count UTF-8 bytes, so a
// document with curly quotes, em dashes or CJK text that the UI accepts
// (e.g. 19,000 characters, several of them 3 bytes each) would be rejected
// here.
func contentLength(content string) int { return saving.ContentLength(content) }

// previewMaxLength caps DocumentSummary.Preview so a "My Documents" row
// stays one line regardless of how long the underlying document is.
const previewMaxLength = 100

// summarize collapses content's whitespace (so a multi-paragraph document
// reads as one line) and truncates it to previewMaxLength runes.
func summarize(content string) string {
	collapsed := strings.Join(strings.Fields(content), " ")
	runes := []rune(collapsed)
	if len(runes) <= previewMaxLength {
		return collapsed
	}
	return string(runes[:previewMaxLength]) + "…"
}

// evictOldestIfAtCap deletes userID's oldest document when they are already
// at MaxDocumentsPerUser, making room for the document about to be created.
// It runs on tx so the caller can commit it together with the INSERT.
func evictOldestIfAtCap(tx *gorm.DB, userID string) error {
	var count int64
	if err := tx.Model(&sqlitex.ReaderDocument{}).
		Where("user_id = ?", userID).Count(&count).Error; err != nil {
		return err
	}
	if count < MaxDocumentsPerUser {
		return nil
	}

	var oldest sqlitex.ReaderDocument
	if err := tx.
		Where("user_id = ?", userID).
		Order("created_at ASC").
		Limit(1).
		Find(&oldest).Error; err != nil {
		return err
	}
	if oldest.ID == "" {
		return nil
	}

	return tx.Delete(&sqlitex.ReaderDocument{}, "id = ?", oldest.ID).Error
}
