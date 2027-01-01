package dictionary

import (
	"context"

	"enx-api/platform/logger"
)

// EnglishAIRow is one shared English-English AI definition (ADR-135).
// word_id points at words.id; senses match the Wiktionary Sense shape.
type EnglishAIRow struct {
	WordID        string
	Senses        []Sense
	Quality       int
	PromptVersion string
}

// EnglishAIStore is the ai_english_definitions table: shared across every
// user who may use AI, whatever the quality score. A second insert for the
// same word_id keeps the first row.
type EnglishAIStore interface {
	Find(ctx context.Context, wordID string) (EnglishAIRow, bool, error)
	// Insert writes row. On conflict with an existing word_id it keeps that
	// row and returns inserted=false.
	Insert(ctx context.Context, row EnglishAIRow) (inserted bool, err error)
}

// UseEnglishAI wires the shared English AI definitions table. Without it a
// Wiktionary miss stays a miss on the first lookup.
func (s *Service) UseEnglishAI(store EnglishAIStore) {
	s.englishAI = store
}

// mayReadEnglishAI is the access rule for stored English AI rows (ADR-135 /
// ADR-079 Decision 2 for Chinese): the table is wired, the user is known and
// CanUseAI is true. NoUser or an entitlement error hides the rows.
func (s *Service) mayReadEnglishAI(ctx context.Context, userID string) bool {
	if s.englishAI == nil || userID == NoUser {
		return false
	}
	canUse, err := s.ent.CanUseAI(ctx, userID)
	if err != nil {
		logger.Warnf("dictionary: entitlement check failed for user %s, hiding English AI definitions: %v", userID, err)
		return false
	}
	return canUse
}

// storedEnglishAI reads the English AI row of wordID; nil when it has none.
func (s *Service) storedEnglishAI(ctx context.Context, wordID string) (*EnglishDefinition, error) {
	row, ok, err := s.englishAI.Find(ctx, wordID)
	if err != nil || !ok {
		return nil, err
	}
	return &EnglishDefinition{Senses: row.Senses}, nil
}

// StoredEnglish reads stored English AI definitions for one request's user,
// for lists of words already looked up (ADR-137 Decision 3). It asks AI access
// at most once, on the first read (ADR-124 Decision 1), and reuses the answer.
// It reads by stored word ID: no words row is added, and neither ECDICT nor a
// model is called.
type StoredEnglish struct {
	s       *Service
	userID  string
	checked bool
	allowed bool
}

// StoredEnglishFor returns the stored-definition reader of userID's request.
func (s *Service) StoredEnglishFor(userID string) *StoredEnglish {
	return &StoredEnglish{s: s, userID: userID}
}

// Read is the stored English AI definition of wordID, nil when the user may
// not read them or the word has none.
func (r *StoredEnglish) Read(ctx context.Context, wordID string) (*EnglishDefinition, error) {
	if !r.checked {
		r.checked, r.allowed = true, r.s.mayReadEnglishAI(ctx, r.userID)
	}
	if !r.allowed || wordID == "" {
		return nil, nil
	}
	return r.s.storedEnglishAI(ctx, wordID)
}

// ReadForWord tries Wiktionary first and reads the stored English AI
// definition by word ID only on a miss. It never creates a word or calls a model.
func (r *StoredEnglish) ReadForWord(ctx context.Context, english, wordID string) (*EnglishDefinition, error) {
	definition, err := r.s.ReadEnglish(ctx, english)
	if err != nil || definition != nil {
		return definition, err
	}
	return r.Read(ctx, wordID)
}

// findEnglishAI is the first-lookup read of a stored English AI row: only for
// a user who may read them; a table read failure is SourceError. The read
// writes nothing.
func (s *Service) findEnglishAI(ctx context.Context, english, key, userID string) (Result, bool, error) {
	if !s.mayReadEnglishAI(ctx, userID) {
		return Result{}, false, nil
	}
	wordID, err := s.existingWordID(ctx, english, key)
	if err != nil {
		logger.Warnf("dictionary: English AI read of %s failed: %v", english, err)
		return Result{English: english, Source: SourceError}, true, nil
	}
	if wordID == "" {
		return Result{}, false, nil
	}
	definition, err := s.storedEnglishAI(ctx, wordID)
	if err != nil {
		logger.Warnf("dictionary: English AI read of word_id %s failed: %v", wordID, err)
		return Result{English: english, Source: SourceError}, true, nil
	}
	if definition == nil {
		return Result{}, false, nil
	}
	return Result{
		ID:         wordID,
		English:    english,
		Source:     SourceLocal,
		Origin:     OriginAI,
		Definition: definition,
	}, true, nil
}

// existingWordID is the words row the English AI write would choose, without
// creating one: the clicked word's live row, else the row spelled as ECDICT's
// answer, else the key. "" means no such row; a failed words read is an error,
// so a stored definition is never taken for a miss.
func (s *Service) existingWordID(ctx context.Context, english, key string) (string, error) {
	id, ok, err := s.words.ID(ctx, english)
	if err != nil || ok {
		return id, err
	}
	if s.external.Available() {
		found, err := s.external.Lookup(ctx, english)
		if err == nil {
			id, ok, err = s.words.ID(ctx, found.English)
			if err != nil || ok {
				return id, err
			}
		}
	}
	id, _, err = s.words.ID(ctx, key)
	return id, err
}
