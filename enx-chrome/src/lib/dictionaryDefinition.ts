// The dictionary definition the side panel sends to the model with an AI
// request (ADR-098 Decision 7): what its word card holds.

import { MAX_PANEL_SENSES } from './englishSenses'
import type { WordCardData } from './panelHistory'

export const dictionaryDefinition = (
  card: Pick<
    WordCardData,
    'explanationLanguage' | 'senses' | 'lemmaNote' | 'dictionaryChinese'
  >
): string | undefined => {
  const senses =
    card.explanationLanguage === 'en'
      ? card.senses?.slice(0, MAX_PANEL_SENSES)
      : undefined
  if (!senses?.length) return card.dictionaryChinese
  // The senses of an inflected form are its lemma's, so the note goes first.
  return [
    ...(card.lemmaNote ? [card.lemmaNote] : []),
    ...senses.map(sense => `${sense.pos}: ${sense.gloss}`),
  ].join('\n')
}
