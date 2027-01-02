// Package adapters implements the dictionary domain's ports on top of the
// application's storage: the words table and ECDICT. It sits outside
// package dictionary because repo/enx sit downstream of it in the import
// graph (dictionary -> stats -> middleware -> enx -> repo).
package adapters

import (
	"context"
	"errors"
	"fmt"

	"enx-api/aitranslate"
	"enx-api/aitranslate/worddef"
	"enx-api/aitranslate/wordeng"
	"enx-api/billing/credit"
	"enx-api/dictionary"
	"enx-api/ecdict"
	"enx-api/platform/logger"
	"enx-api/preferences"
	"enx-api/repo"
	sqlitex "enx-api/schema"

	"gorm.io/gorm"
)

// WordLookupRecords is the dictionary.WordLookupRecords backed by the words
// table.
type WordLookupRecords struct{}

func (WordLookupRecords) WordExists(_ context.Context, wordID string) (bool, error) {
	return repo.WordExists(wordID)
}

// LookupEvents is the dictionary.LookupEventStore backed by the
// lookup_events table.
type LookupEvents struct{}

func (LookupEvents) Add(ctx context.Context, e dictionary.LookupEvent) error {
	return repo.AddLookupEvent(ctx, sqlitex.LookupEvent{
		UserID:          e.UserID,
		At:              e.At.UnixMilli(),
		TZOffsetMinutes: e.TZOffsetMinutes,
		Outcome:         string(e.Outcome),
	})
}

// WordsTable is the dictionary.WordStore backed by the words table.
type WordsTable struct{ db *gorm.DB }

// NewWords returns the word store on db, the application database. Find and
// Add still go through the legacy repo, which uses the same database in
// production.
func NewWords(db *gorm.DB) WordsTable { return WordsTable{db: db} }

func (t WordsTable) Find(_ context.Context, english string, includeAI bool) (string, dictionary.Entry, bool, error) {
	w, err := repo.FindWordForLookup(english, includeAI)
	if err != nil {
		return "", dictionary.Entry{}, false, err
	}
	if w.Id == "" {
		return "", dictionary.Entry{}, false, nil
	}
	return w.Id, dictionary.Entry{
		English:       w.English,
		Chinese:       w.Chinese,
		Pronunciation: w.Pronunciation,
		Origin:        dictionary.Origin(w.Source),
	}, true, nil
}

func (t WordsTable) Add(ctx context.Context, entry dictionary.Entry) (string, error) {
	row := repo.Word{
		English:       entry.English,
		Chinese:       entry.Chinese,
		Pronunciation: entry.Pronunciation,
		Source:        repo.WordSourceECDICT,
	}
	if entry.Origin == dictionary.OriginAI {
		quality, version := entry.Quality, entry.PromptVersion
		row.Source = repo.WordSourceAI
		row.AIQuality = &quality
		row.AIPromptVersion = &version
	}
	if entry.Origin == dictionary.OriginWiktionary {
		row.Source = string(dictionary.OriginWiktionary)
	}
	if err := repo.InsertWord(&row); err != nil {
		// words.english is UNIQUE: the headword is already cached.
		existing := repo.GetWordByEnglish(entry.English)
		if existing.Id == "" {
			return "", err
		}
		if err := fillEmptyWord(t.db.WithContext(ctx), existing.Id, row); err != nil {
			return "", err
		}
		return existing.Id, nil
	}
	return row.Id, nil
}

// ID finds the live row in any case and either apostrophe (ADR-043).
func (t WordsTable) ID(ctx context.Context, english string) (string, bool, error) {
	var ids []string
	err := t.db.WithContext(ctx).Model(&repo.Word{}).
		Where("english = ? AND deleted_at IS NULL", repo.CanonicalEnglish(english)).
		Limit(1).Pluck("id", &ids).Error
	if err != nil || len(ids) == 0 {
		return "", false, err
	}
	return ids[0], true, nil
}

// Ecdict is the dictionary.ExternalDictionary backed by ECDICT.
type Ecdict struct{}

func (Ecdict) Available() bool { return ecdict.IsAvailable() }

func (Ecdict) Lookup(ctx context.Context, english string) (dictionary.Entry, error) {
	row, _, err := ecdict.Find(ctx, english)
	switch {
	case errors.Is(err, ecdict.ErrNotFound):
		return dictionary.Entry{}, dictionary.ErrNotInDictionary
	case errors.Is(err, ecdict.ErrTimeout):
		return dictionary.Entry{}, dictionary.ErrExternalTimeout
	case err != nil:
		return dictionary.Entry{}, err
	}
	return dictionary.Entry{
		English:       row.Word,
		Chinese:       row.Translation,
		Pronunciation: row.Phonetic,
		Exchange:      row.Exchange,
	}, nil
}

// AIDefiner is the dictionary.WordDefiner backed by a provider's DefineWord.
type AIDefiner struct {
	Definer aitranslate.WordDefiner
}

func (a AIDefiner) DefineWord(ctx context.Context, word string) (dictionary.Definition, dictionary.AIUsage, error) {
	res, u, err := a.Definer.DefineWord(ctx, word)
	usage := dictionary.AIUsage{PromptTokens: u.PromptTokens, CompletionTokens: u.CompletionTokens}
	switch {
	case errors.Is(err, worddef.ErrInvalidReply):
		return dictionary.Definition{}, usage, fmt.Errorf("%w: %v", dictionary.ErrInvalidAIReply, err)
	case err != nil:
		return dictionary.Definition{}, usage, err
	}
	return dictionary.Definition{IsWord: res.IsWord, Quality: res.Quality, Chinese: res.Chinese()}, usage, nil
}

// AIEnglishDefiner is the dictionary.EnglishWordDefiner backed by a provider's
// DefineEnglishWord.
type AIEnglishDefiner struct {
	Definer aitranslate.EnglishWordDefiner
}

func (a AIEnglishDefiner) DefineEnglishWord(ctx context.Context, word string) (dictionary.EnglishModelDefinition, dictionary.AIUsage, error) {
	res, u, err := a.Definer.DefineEnglishWord(ctx, word)
	usage := dictionary.AIUsage{PromptTokens: u.PromptTokens, CompletionTokens: u.CompletionTokens}
	switch {
	case errors.Is(err, wordeng.ErrInvalidReply):
		return dictionary.EnglishModelDefinition{}, usage, fmt.Errorf("%w: %v", dictionary.ErrInvalidAIReply, err)
	case err != nil:
		return dictionary.EnglishModelDefinition{}, usage, err
	}
	senses := make([]dictionary.Sense, len(res.Senses))
	for i, s := range res.Senses {
		senses[i] = dictionary.Sense{POS: s.POS, Gloss: s.Gloss, Example: s.Example}
	}
	return dictionary.EnglishModelDefinition{IsWord: res.IsWord, Quality: res.Quality, Senses: senses}, usage, nil
}

// TokenBilling is the dictionary.AIBilling that charges the credit ledger by
// token usage, at Pricing.
type TokenBilling struct {
	Ledger  *credit.Ledger
	Pricing credit.TokenPricing
	// Feature names the charge in the ledger.
	Feature string
}

func (b TokenBilling) Priced() bool { return b.Pricing.Priced() }

func (b TokenBilling) Balance(ctx context.Context, userID string) (int64, error) {
	return b.Ledger.Balance(ctx, userID)
}

// Settle returns the cost even when the ledger write fails.
func (b TokenBilling) Settle(ctx context.Context, userID string, usage dictionary.AIUsage) (int64, error) {
	cost := b.Pricing.Cost(usage.PromptTokens, usage.CompletionTokens)
	logger.Infof("dictionary: %s billed user=%s cost=%d", b.Feature, userID, cost)
	return cost, b.Ledger.Settle(ctx, userID, b.Feature, cost)
}

// ExplanationLanguages is the dictionary.ExplanationLanguages backed by the
// user's explanationLanguage preference.
type ExplanationLanguages struct {
	Preferences interface {
		Get(ctx context.Context, userID string) (map[preferences.Key]preferences.View, error)
		EffectiveEnum(ctx context.Context, userID string, key preferences.Key) (string, error)
		EffectiveNoInfer(ctx context.Context, userID string, key preferences.Key) (any, error)
	}
}

// SentenceSpanPairs is the span-pair setting alone, read without settling the
// explanation language: for a request that names its own language (ADR-146
// Decision 3). An unavailable value is off, as in SentencePreferences.
func (l ExplanationLanguages) SentenceSpanPairs(ctx context.Context, userID string) (bool, error) {
	value, err := l.Preferences.EffectiveNoInfer(ctx, userID, preferences.SentenceSpanPairs)
	if err != nil {
		return false, err
	}
	on, _ := value.(bool)
	return on, nil
}

// SentencePreferences is what sentence translation reads: the explanation
// language and whether to ask for span pairs, from one preference read. An
// unavailable span-pair value is off.
func (l ExplanationLanguages) SentencePreferences(ctx context.Context, userID string) (dictionary.Language, bool, error) {
	views, err := l.Preferences.Get(ctx, userID)
	if err != nil {
		return "", false, err
	}
	lang, ok := views[preferences.ExplanationLanguage].Effective.(string)
	if !ok {
		return "", false, errors.New("dictionary: no explanation language preference")
	}
	spanPairs, _ := views[preferences.SentenceSpanPairs].Effective.(bool)
	return dictionary.Language(lang), spanPairs, nil
}

func (l ExplanationLanguages) ExplanationLanguage(ctx context.Context, userID string) (dictionary.Language, error) {
	value, err := l.Preferences.EffectiveEnum(ctx, userID, preferences.ExplanationLanguage)
	return dictionary.Language(value), err
}

// AIPolicy tells the lookup response what the AI fallback offers a user who
// just missed a word: whether they can use it, and whether it runs by itself.
type AIPolicy struct {
	// Service reports whether the fallback is wired and priced.
	Service interface{ AIConfigured() bool }
	// Entitlements is the shared "may this user use AI" judgement.
	Entitlements dictionary.Entitlements
	// Preferences supplies the user's switch.
	Preferences interface {
		Effective(ctx context.Context, userID string, key preferences.Key) (bool, error)
	}
}

// Fallback fails closed: a failed check means the user is offered nothing,
// never an AI call they did not ask for.
func (p AIPolicy) Fallback(ctx context.Context, userID string) (canUse, auto bool) {
	if !p.Service.AIConfigured() {
		return false, false
	}
	can, err := p.Entitlements.CanUseAI(ctx, userID)
	if err != nil || !can {
		if err != nil {
			logger.Warnf("dictionary: entitlement check failed for user %s, offering no AI fallback: %v", userID, err)
		}
		return false, false
	}
	on, err := p.Preferences.Effective(ctx, userID, preferences.AIWordFallback)
	if err != nil {
		logger.Warnf("dictionary: preference read failed for user %s, not running the AI fallback by itself: %v", userID, err)
		return true, false
	}
	return true, on
}
