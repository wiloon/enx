// Which dictionary senses a side panel word card lists, and which of them it
// folds away (ADR-103 Decision 2). A Wiktionary sense is one sense in English
// mode; each line of the Chinese definition is one in zh-Hans mode.

import { MAX_PANEL_SENSES } from './englishSenses'
import type { WordCardData } from './panelHistory'

const MAX_SHOWN_SENSES = 2
const CHINESE_PART_OF_SPEECH = /^[a-z]+\./i
const CHINESE_PROPER_NOUN = /\[(人名|地名)\]/

export type CardSense = {
  // 1-based position in the card's list, shown and folded alike.
  number: number
  pos: string
  text: string
  example?: string
}

type DictionarySense = Omit<CardSense, 'number'> & { proper: boolean }

type DictionaryFields = Pick<
  WordCardData,
  'explanationLanguage' | 'senses' | 'dictionaryChinese'
>

const dictionarySenses = (card: DictionaryFields): DictionarySense[] => {
  if (card.explanationLanguage === 'en') {
    return (card.senses ?? []).map(sense => ({
      pos: sense.pos,
      text: sense.gloss,
      example: sense.example,
      proper: sense.pos === 'name',
    }))
  }
  return (card.dictionaryChinese ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => ({
      pos: CHINESE_PART_OF_SPEECH.exec(line)?.[0].toLowerCase() ?? '',
      text: line,
      proper: CHINESE_PROPER_NOUN.test(line),
    }))
}

// The first 8 in dictionary order, without the proper nouns unless they are
// all there is.
export const cardSenses = (card: DictionaryFields): CardSense[] => {
  const capped = dictionarySenses(card).slice(0, MAX_PANEL_SENSES)
  const common = capped.filter(sense => !sense.proper)
  return (common.length ? common : capped).map(
    ({ pos, text, example }, i) => ({ number: i + 1, pos, text, example })
  )
}

// Shown: the first sense of each part of speech, up to two; a single part of
// speech fills the second place with its next sense. The rest is folded.
export const foldSenses = (
  senses: readonly CardSense[]
): { shown: CardSense[]; folded: CardSense[] } => {
  const firstOfEach = senses.filter(
    (sense, i) => senses.findIndex(s => s.pos === sense.pos) === i
  )
  const shown = (
    firstOfEach.length < MAX_SHOWN_SENSES ? senses : firstOfEach
  ).slice(0, MAX_SHOWN_SENSES)
  return { shown, folded: senses.filter(sense => !shown.includes(sense)) }
}
