package dictionary

import (
	"cmp"
	"context"
	"slices"

	"enx-api/dictionary/wordform"
	"enx-api/utils/logger"
)

// maxSenses is the most senses an English definition carries.
const maxSenses = 10

// resolveEnglish explains english from Wiktionary, then the shared English AI
// table for users who may use AI (ADR-098): never from the words table or
// ECDICT for the definition. A miss is SourceMiss and a read failure
// SourceError; the AI table read writes nothing.
func (s *Service) resolveEnglish(ctx context.Context, english, userID string) (Result, error) {
	if s.wiktionary == nil || !s.wiktionary.Available() {
		return Result{}, ErrWiktionaryUnavailable
	}
	key := wordform.Key(english)
	definition, err := s.englishDefinition(ctx, key)
	switch {
	case err != nil:
		logger.Warnf("dictionary: Wiktionary read of %s failed: %v", key, err)
		return Result{English: english, Source: SourceError}, nil
	case definition == nil:
		if res, ok, err := s.findEnglishAI(ctx, english, key, userID); ok || err != nil {
			return res, err
		}
		return Result{English: english, Source: SourceMiss}, nil
	}
	return Result{
		ID:         s.wordID(ctx, english, key),
		English:    english,
		Source:     SourceWiktionary,
		Origin:     OriginWiktionary,
		Definition: definition,
	}, nil
}

// ReadEnglish is how Wiktionary explains english, nil when it does not know
// it. It only reads: unlike Resolve it gives the word no row (ADR-098), so
// lists of words already looked up can use it.
func (s *Service) ReadEnglish(ctx context.Context, english string) (*EnglishDefinition, error) {
	if s.wiktionary == nil || !s.wiktionary.Available() {
		return nil, ErrWiktionaryUnavailable
	}
	return s.englishDefinition(ctx, wordform.Key(english))
}

// englishDefinition is nil when Wiktionary does not know key. The senses are
// the key's own, or its lemma's, with a note, when it is only a form of one:
// it has no entries, or is marked LemmaPreferred. Own senses carry an "also"
// note when the key has a LemmaAlso. The pronunciation is always the key's own.
func (s *Service) englishDefinition(ctx context.Context, key string) (*EnglishDefinition, error) {
	records, err := s.wiktionary.Read(ctx, key)
	if err != nil {
		return nil, err
	}
	entries, note, noted := records.Entries, "", ""
	// Of several lemmas ("axes"), the first one named is the one explained.
	i := slices.IndexFunc(records.Forms, func(f WiktionaryForm) bool { return f.LemmaKey != key })
	if i >= 0 && (len(entries) == 0 || records.LemmaPreferred) {
		lemma := records.Forms[i]
		note, noted = lemmaNote(lemma, records.Forms), lemma.Lemma
		lemmaRecords, err := s.wiktionary.Read(ctx, lemma.LemmaKey)
		if err != nil {
			return nil, err
		}
		entries = lemmaRecords.Entries
	} else if j := slices.IndexFunc(records.Forms, func(f WiktionaryForm) bool { return f.LemmaKey == records.LemmaAlso }); j >= 0 {
		// "also": the senses below are the key's own, not the lemma's.
		note, noted = "also "+lemmaNote(records.Forms[j], records.Forms), records.Forms[j].Lemma
	}
	if len(entries) == 0 {
		return nil, nil
	}

	definition := &EnglishDefinition{LemmaNote: note, Lemma: noted}
	for _, e := range entries {
		for _, sense := range e.Senses {
			if len(definition.Senses) < maxSenses {
				definition.Senses = append(definition.Senses, Sense{POS: e.POS, Gloss: sense.Gloss, Example: sense.Example})
			}
		}
	}
	var own []IPA
	for _, e := range records.Entries {
		own = append(own, e.IPA)
	}
	for _, ipa := range append(own, records.FormIPA...) {
		definition.PronunciationUS = cmp.Or(definition.PronunciationUS, ipa.US)
		definition.PronunciationUK = cmp.Or(definition.PronunciationUK, ipa.UK)
	}
	return definition, nil
}

// lemmaNote says how a word relates to lemma, from the tags of the forms rows
// naming it; the first matching rule wins. Past forms carry person and number
// too ("past singular third-person"), so the third-person singular and plural
// rules read only the rows not tagged past. The third-person singular rule also
// needs both tags on one row: pooled across rows, "singular" and "third-person"
// may describe different forms, as for "are".
func lemmaNote(lemma WiktionaryForm, forms []WiktionaryForm) string {
	var tags, nonPastTags []string
	pastTense, thirdPersonSingular := false, false
	for _, f := range forms {
		if f.LemmaKey != lemma.LemmaKey {
			continue
		}
		tags = append(tags, f.Tags...)
		if !slices.Contains(f.Tags, "past") {
			nonPastTags = append(nonPastTags, f.Tags...)
			thirdPersonSingular = thirdPersonSingular || slices.Contains(f.Tags, "third-person") && slices.Contains(f.Tags, "singular")
		}
		pastTense = pastTense || slices.Contains(f.Tags, "past") && !slices.Contains(f.Tags, "participle")
	}
	has := func(wanted ...string) bool {
		return slices.ContainsFunc(wanted, func(tag string) bool { return slices.Contains(tags, tag) })
	}
	var relation string
	switch {
	case has("misspelling"):
		relation = "misspelling"
	case has("abbreviation", "initialism", "acronym"):
		relation = "abbreviation"
	case has("alt-of", "alternative"):
		relation = "alternative form"
	case thirdPersonSingular:
		relation = "third-person singular"
	case slices.Contains(nonPastTags, "plural"):
		relation = "plural"
	case pastTense:
		relation = "past tense"
	case has("past") && has("participle"):
		relation = "past participle"
	case has("gerund") || has("present") && has("participle"):
		relation = "present participle"
	case has("comparative"):
		relation = "comparative"
	case has("superlative"):
		relation = "superlative"
	default:
		relation = "form"
	}
	return relation + " of " + lemma.Lemma
}

// wordID gives a Wiktionary hit its words row (ADR-098 Decision 5): the
// clicked word's live row, else the row ECDICT's answer creates, else one with
// no Chinese under key. It is empty when no row can be read or stored.
func (s *Service) wordID(ctx context.Context, english, key string) string {
	id, ok, err := s.words.ID(ctx, english)
	if err != nil {
		logger.Warnf("dictionary: could not read the row of %s: %v", english, err)
		return ""
	}
	if ok {
		return id
	}
	entry := Entry{English: key, Origin: OriginWiktionary}
	if s.external.Available() {
		found, err := s.external.Lookup(ctx, english)
		if err == nil {
			entry = found
		}
	}
	id, err = s.words.Add(ctx, entry)
	if err != nil {
		logger.Errorf("dictionary: could not cache %s: %v", entry.English, err)
		return ""
	}
	return id
}
