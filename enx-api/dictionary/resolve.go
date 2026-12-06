package dictionary

import (
	"context"
	"errors"

	"enx-api/dictionary/ecdictexchange"
	"enx-api/dictionary/wordform"
	"enx-api/dictsample"
	"enx-api/utils/logger"
)

// Source names where a resolved lookup's definition came from.
type Source string

const (
	SourceLocal   Source = "local"   // the words table
	SourceEcdict  Source = "ecdict"  // ECDICT, now cached in the words table
	SourceMiss    Source = "miss"    // neither knows the word
	SourceTimeout Source = "timeout" // ECDICT gave up before answering
	SourceError   Source = "error"   // a dictionary failed, or the caller gave up
	// SourceWiktionary: the Wiktionary file, for an English explanation.
	SourceWiktionary Source = "wiktionary"
)

var (
	// ErrNotInDictionary: the external dictionary answered, and it doesn't
	// know the word.
	ErrNotInDictionary = errors.New("dictionary: word not in the external dictionary")
	// ErrExternalTimeout: the external dictionary gave up before answering.
	ErrExternalTimeout = errors.New("dictionary: external dictionary timed out")
)

// Origin is where a definition first came from (ADR-045). It is how a client
// tells an ECDICT definition from one an AI wrote.
type Origin string

const (
	OriginECDICT Origin = "ecdict"
	OriginAI     Origin = "ai"
	// OriginWiktionary is also the source of a words row an English lookup
	// created with no Chinese (ADR-098 Decision 5).
	OriginWiktionary Origin = "wiktionary"
)

// Entry is one English word's dictionary definition.
type Entry struct {
	English       string
	Chinese       string
	Pronunciation string
	// Origin is set on entries read from the WordStore; the zero value means
	// ECDICT.
	Origin Origin
	// For an AI-made entry only: the model's 0-10 confidence and the prompt
	// version that produced it, stored with the row (ADR-045).
	Quality       int
	PromptVersion string
	// Exchange is ECDICT's exchange field, set on an external dictionary's
	// answer only; it is not stored.
	Exchange string
}

// Result is a resolved word lookup. ID is the words row id; it is empty on a
// miss, and in the rare case an ECDICT entry could not be cached.
type Result struct {
	ID            string
	English       string
	Chinese       string
	Pronunciation string
	Source        Source
	// Origin is empty on a miss.
	Origin Origin
	// Definition is set on an English explanation only; Chinese and
	// Pronunciation are then empty.
	Definition *EnglishDefinition
	// Lemma is the base form a client may link to, in either language. Only
	// ResolveWithLemma sets it (ADR-079 Decision 1).
	Lemma string
	// ecdictLemma is the linkable lemma of the external row just read, kept for
	// ResolveWithLemma.
	ecdictLemma string
}

// WordStore is the application's own word cache: the words table.
type WordStore interface {
	// Find returns the cached word, exact match first, then
	// case-insensitive; ok is false when it is not cached. Unless includeAI,
	// it leaves out AI-made definitions no admin has edited: those are only
	// for users who can use AI (ADR-045 Decision 6). The exclusion is the
	// store's job, so a hidden row is never read.
	Find(ctx context.Context, english string, includeAI bool) (id string, entry Entry, ok bool, err error)
	// Add caches entry, with entry.Origin as the row's source, and returns
	// its id. When entry.English is already
	// cached -- an inflection resolved to a cached headword ("ran" ->
	// "run"), or a concurrent lookup added it first -- it returns the
	// existing row's id.
	Add(ctx context.Context, entry Entry) (id string, err error)
	// ID returns the id of the live row for english, whatever it holds and
	// whoever may see its definition; ok is false when there is none.
	ID(ctx context.Context, english string) (id string, ok bool, err error)
}

// ExternalDictionary is a read-only dictionary consulted when the WordStore
// misses. ECDICT today; ADR-030's provider chain adds more.
type ExternalDictionary interface {
	Available() bool
	// Lookup resolves english, possibly to its headword (Entry.English). It
	// returns ErrNotInDictionary when the dictionary doesn't know the word,
	// ErrExternalTimeout when it gave up, or any other error when it failed.
	Lookup(ctx context.Context, english string) (Entry, error)
}

// Meter charges n against a user's daily lookup quota (ADR-029, ADR-079
// Decision 5), all or nothing. It returns ErrQuotaExceeded or nil. Callers
// charge before they resolve: QUERY its distinct words, each old lookup GET
// and POST /api/me/word-lookups one.
type Meter interface {
	Charge(ctx context.Context, userID string, n int) error
}

// Entitlements says whether a user may use AI features (ADR-045 Decision 14).
type Entitlements interface {
	CanUseAI(ctx context.Context, userID string) (bool, error)
}

// Service resolves user word lookups (ADR-018's single lookup seam).
type Service struct {
	words      WordStore
	external   ExternalDictionary
	wiktionary Wiktionary // nil: English-English is unavailable
	ent        Entitlements
	ai         *aiFallback // nil until EnableAI
	aiRecorder AIWordRecorder
	englishAI  EnglishAIStore // nil: no English AI table
}

// NoUser is the userID of a lookup made without an account (ADR-095): it
// sees only the definitions every user may see and asks no entitlement.
const NoUser = ""

func NewService(words WordStore, external ExternalDictionary, ent Entitlements, wiktionary Wiktionary) *Service {
	return &Service{words: words, external: external, ent: ent, wiktionary: wiktionary}
}

// findCached reads the words table for userID. It looks first at the rows
// every user may see, which is the whole cache for nearly every lookup and
// costs no entitlement check. Only on a miss does it ask whether userID may
// use AI and, if so, look again for AI-made rows. A user who may not never
// has such a row read at all, and an entitlement error counts as "may not":
// the worst outcome is a paying user briefly not seeing an AI definition.
// NoUser never gets past the first read (ADR-095 Decision 1).
func (s *Service) findCached(ctx context.Context, english, userID string) (string, Entry, bool, error) {
	id, entry, ok, err := s.words.Find(ctx, english, false)
	if err != nil || ok || userID == NoUser {
		return id, entry, ok, err
	}
	canUseAI, err := s.ent.CanUseAI(ctx, userID)
	if err != nil {
		logger.Warnf("dictionary: entitlement check failed for user %s, hiding AI definitions: %v", userID, err)
		return "", Entry{}, false, nil
	}
	if !canUseAI {
		return "", Entry{}, false, nil
	}
	return s.words.Find(ctx, english, true)
}

// Resolve turns a normalized English word into its definition in lang. In
// zh-Hans it reads the local words table first (AI-made definitions only for
// users who may use AI), then the external dictionary, caching an external hit
// in the words table. An English explanation comes from Wiktionary only; see
// resolveEnglish.
//
// It does not meter: each caller charges the daily quota before it resolves
// (ADR-079, revising ADR-018 B2).
//
// Besides a WordStore read error, it returns only the sentinels
// ErrEcdictUnavailable (not cached, and no external dictionary configured)
// and ErrWiktionaryUnavailable (no Wiktionary for an English explanation).
func (s *Service) Resolve(ctx context.Context, english, userID string, lang Language) (Result, error) {
	if lang == LanguageEnglish {
		return s.resolveEnglish(ctx, english, userID)
	}
	id, cached, ok, err := s.findCached(ctx, english, userID)
	if err != nil {
		return Result{}, err
	}
	if ok {
		// ADR-030 Decision 0 ②: a local hit belongs in the miss-rate
		// denominator too.
		dictsample.Word(english, dictsample.SourceLocal)
		return Result{
			ID:            id,
			English:       english,
			Chinese:       cached.Chinese,
			Pronunciation: cached.Pronunciation,
			Source:        SourceLocal,
			Origin:        originOrECDICT(cached.Origin),
		}, nil
	}

	if !s.external.Available() {
		return Result{}, ErrEcdictUnavailable
	}
	res := s.fromExternal(ctx, english)
	switch res.Source {
	case SourceMiss:
		dictsample.Word(english, dictsample.SourceNone)
	case SourceEcdict:
		dictsample.Word(english, dictsample.SourceEcdict)
	}
	return res, nil
}

// ResolveWithLemma is Resolve, also naming the word's base form where the
// lookup can run it: the one the English explanation's note names, or the one
// ECDICT's row for english names. A word answered from the words table costs
// one more external read for it (ADR-079 Decision 1).
func (s *Service) ResolveWithLemma(ctx context.Context, english, userID string, lang Language) (Result, error) {
	res, err := s.Resolve(ctx, english, userID, lang)
	switch {
	case err != nil:
	case res.Definition != nil:
		res.Lemma = linkableLemma(english, res.Definition.Lemma)
	case lang == LanguageEnglish:
	case res.Source == SourceEcdict:
		res.Lemma = res.ecdictLemma
	case res.Source == SourceLocal:
		res.Lemma = s.readECDICTLemma(ctx, english)
	}
	return res, err
}

// readECDICTLemma is best effort: the cached definition is answered without a
// lemma when the external dictionary gives no row.
func (s *Service) readECDICTLemma(ctx context.Context, english string) string {
	if !s.external.Available() {
		return ""
	}
	entry, err := s.external.Lookup(ctx, english)
	if err != nil {
		if !errors.Is(err, ErrNotInDictionary) {
			logger.Warnf("dictionary: lemma read of %s failed: %v", english, err)
		}
		return ""
	}
	return entryLemma(english, entry)
}

// entryLemma is the lemma entry names for english. A row for another headword
// (a strip-word fallback) names none.
func entryLemma(english string, entry Entry) string {
	if wordform.Key(entry.English) != wordform.Key(english) {
		return ""
	}
	return linkableLemma(english, ecdictexchange.Lemma(entry.Exchange))
}

// linkableLemma is lemma when a lookup accepts it as a single word other than
// english, else empty.
func linkableLemma(english, lemma string) string {
	if _, err := singleWord(lemma); err != nil || wordform.Key(lemma) == wordform.Key(english) {
		return ""
	}
	return lemma
}

// fromExternal asks the external dictionary for english and turns the answer
// into a Result: SourceEcdict (cached in the words table), SourceMiss, or --
// when it could not answer -- SourceTimeout or SourceError. It does not meter
// and does not sample; callers do both.
func (s *Service) fromExternal(ctx context.Context, english string) Result {
	entry, err := s.external.Lookup(ctx, english)
	switch {
	case errors.Is(err, ErrNotInDictionary):
		return Result{English: english, Source: SourceMiss}
	case errors.Is(err, ErrExternalTimeout):
		// No definition for the user, as for a miss; labelled apart so the
		// miss rate measures dictionary coverage only (ADR-040).
		return Result{English: english, Source: SourceTimeout}
	case err != nil:
		logger.Warnf("dictionary: external lookup of %s failed: %v", english, err)
		return Result{English: english, Source: SourceError}
	}

	id, err := s.words.Add(ctx, entry)
	if err != nil {
		// Still answer with the definition; the caller skips the review
		// bookkeeping, which needs a persisted word id.
		logger.Errorf("dictionary: could not cache %s: %v", entry.English, err)
		id = ""
	}
	return Result{
		ID:            id,
		English:       entry.English,
		Chinese:       entry.Chinese,
		Pronunciation: entry.Pronunciation,
		Source:        SourceEcdict,
		Origin:        OriginECDICT,
		ecdictLemma:   entryLemma(english, entry),
	}
}

// originOrECDICT reads the zero Origin as ECDICT, the only origin there was
// before ADR-045.
func originOrECDICT(o Origin) Origin {
	if o == "" {
		return OriginECDICT
	}
	return o
}
