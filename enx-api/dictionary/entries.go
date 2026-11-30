package dictionary

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"enx-api/dictionary/wordform"
	"enx-api/utils/logger"
)

// MaxBatchWords is the most raw entries one batch may name (ADR-079
// Decision 1).
const MaxBatchWords = 100

// ErrInvalidBatch: the batch is empty, names more than MaxBatchWords
// entries, or has an entry that is a sentence or nothing once normalized.
var ErrInvalidBatch = errors.New("dictionary: invalid batch")

// EntryStatus is how one word of a batch resolved.
type EntryStatus string

const (
	EntryFound    EntryStatus = "found"
	EntryNotFound EntryStatus = "not_found" // no dictionary knows the word
	// EntryFailed: no answer this time (a timeout, a source or store error,
	// ECDICT unavailable). Never passed off as not found.
	EntryFailed EntryStatus = "failed"
)

// AIFallbackOffer is what the AI word fallback offers a user who missed a
// word: CanUse, they may run it; Auto, it should start by itself.
type AIFallbackOffer struct {
	CanUse bool
	Auto   bool
}

// EntryResult is one distinct word of a batch.
type EntryResult struct {
	// Word is the normalized form the caller asked for. Result.English may
	// be a different headword ("ran" -> "run").
	Word   string
	Status EntryStatus
	// Result is set when Status is EntryFound; its ID is empty when the
	// ECDICT hit could not be cached.
	Result Result
	// AIFallback is set when Status is EntryNotFound and a policy exists
	// (zh-Hans and en; ADR-098 Decision 5).
	AIFallback *AIFallbackOffer
	// Language is the explanation language the word was answered in; empty
	// when the user's could not be read.
	Language Language
}

// Resolver resolves one normalized word for a user: Service in production.
type Resolver interface {
	Resolve(ctx context.Context, english, userID string, lang Language) (Result, error)
}

// AIFallbackPolicy says what the AI fallback offers a user.
type AIFallbackPolicy interface {
	Fallback(ctx context.Context, userID string) (canUse, auto bool)
}

// LookedUpWords reads the user's non-deleted words with a positive query count,
// including known words, restricted to the normalized batch words.
type LookedUpWords interface {
	LookedUpWords(ctx context.Context, userID string, words []string) ([]string, error)
}

// Entries reads batch definitions without lookup events or query counts.
// Only words the user has not looked up consume quota (ADR-080).
type Entries struct {
	resolver Resolver
	lookedUp LookedUpWords
	meter    Meter
	policy   AIFallbackPolicy // nil: misses offer no AI fallback

	languages ExplanationLanguages
}

func NewEntries(resolver Resolver, meter Meter, policy AIFallbackPolicy, lookedUp LookedUpWords, languages ExplanationLanguages) *Entries {
	return &Entries{resolver: resolver, meter: meter, policy: policy, lookedUp: lookedUp, languages: languages}
}

// Lookup normalizes raw like the lookup GET, drops exact duplicates, charges
// only distinct words userID has not looked up to quota, then resolves each, in
// the order first named. An invalid batch is ErrInvalidBatch and an
// over-quota one ErrQuotaExceeded; neither is charged or resolved. Any other
// meter error fails open (ADR-029 E2). Looked-up words match without case;
// a failed read charges the whole batch. An all-looked-up batch skips the meter.
// A non-empty override is the explanation language of the batch, and the
// user's preference is not read (ADR-103). Otherwise the preference is read
// once per batch; if it cannot be read, every word is EntryFailed rather than
// answered in a language the user may not want (ADR-098).
func (e *Entries) Lookup(ctx context.Context, userID string, raw []string, override Language) ([]EntryResult, error) {
	words, err := distinctWords(raw)
	if err != nil {
		return nil, err
	}
	charge := len(words)
	if e.lookedUp != nil {
		lookedUp, readErr := e.lookedUp.LookedUpWords(ctx, userID, words)
		if readErr != nil {
			logger.Warnf("dictionary: looked-up words read failed for user %s, charging the whole batch: %v", userID, readErr)
		} else {
			seen := make(map[string]bool, len(lookedUp))
			for _, word := range lookedUp {
				seen[strings.ToLower(word)] = true
			}
			for _, word := range words {
				if seen[strings.ToLower(word)] {
					charge--
				}
			}
		}
	}
	if charge > 0 {
		if err := e.meter.Charge(ctx, userID, charge); errors.Is(err, ErrQuotaExceeded) {
			return nil, err
		} else if err != nil {
			logger.Warnf("dictionary: lookup quota charge failed for user %s, allowing the batch: %v", userID, err)
		}
	}

	results := make([]EntryResult, len(words))
	lang := override
	if lang == "" {
		lang, err = e.languages.ExplanationLanguage(ctx, userID)
		if err != nil {
			logger.Warnf("dictionary: explanation language read failed for user %s, failing the batch: %v", userID, err)
			for i, word := range words {
				results[i] = EntryResult{Word: word, Status: EntryFailed}
			}
			return results, nil
		}
	}
	var offer *AIFallbackOffer
	for i, word := range words {
		results[i] = resolveEntry(ctx, e.resolver, word, userID, lang)
		if results[i].Status == EntryNotFound && e.policy != nil {
			if offer == nil {
				canUse, auto := e.policy.Fallback(ctx, userID)
				offer = &AIFallbackOffer{CanUse: canUse, Auto: auto}
			}
			results[i].AIFallback = offer
		}
	}
	return results, nil
}

// resolveEntry resolves one normalized word into its batch status: found,
// not found, or failed (never passed off as not found).
func resolveEntry(ctx context.Context, resolver Resolver, word, userID string, lang Language) EntryResult {
	result := resolveStatus(ctx, resolver, word, userID, lang)
	result.Language = lang
	return result
}

func resolveStatus(ctx context.Context, resolver Resolver, word, userID string, lang Language) EntryResult {
	res, err := resolver.Resolve(ctx, word, userID, lang)
	switch {
	case errors.Is(err, ErrEcdictUnavailable), errors.Is(err, ErrWiktionaryUnavailable):
		return EntryResult{Word: word, Status: EntryFailed}
	case err != nil:
		logger.Warnf("dictionary: batch lookup of %s failed: %v", word, err)
		return EntryResult{Word: word, Status: EntryFailed}
	}
	switch res.Source {
	case SourceLocal, SourceEcdict, SourceWiktionary:
		return EntryResult{Word: word, Status: EntryFound, Result: res}
	case SourceMiss:
		return EntryResult{Word: word, Status: EntryNotFound}
	default:
		return EntryResult{Word: word, Status: EntryFailed}
	}
}

// distinctWords validates raw and returns its normalized words, each once.
func distinctWords(raw []string) ([]string, error) {
	if len(raw) == 0 || len(raw) > MaxBatchWords {
		return nil, fmt.Errorf("%w: %d entries, want 1 to %d", ErrInvalidBatch, len(raw), MaxBatchWords)
	}
	seen := make(map[string]bool, len(raw))
	words := make([]string, 0, len(raw))
	for _, entry := range raw {
		if strings.Contains(entry, " ") {
			return nil, fmt.Errorf("%w: %q is not a single word", ErrInvalidBatch, entry)
		}
		word := wordform.Normalize(entry)
		if word == "" {
			return nil, fmt.Errorf("%w: %q has no letters", ErrInvalidBatch, entry)
		}
		if !seen[word] {
			seen[word] = true
			words = append(words, word)
		}
	}
	return words, nil
}
