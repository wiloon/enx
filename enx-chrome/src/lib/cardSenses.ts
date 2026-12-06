// Which dictionary senses a side panel word card lists, and which of them it
// folds away (ADR-103 Decision 2). A Wiktionary sense is one sense in English
// mode; each line of the Chinese definition is one in zh-Hans mode.

import { MAX_PANEL_SENSES } from './englishSenses'
import type { ContextSense, WordCardData } from './panelHistory'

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
// speech fills the second place with its next sense. The rest is folded. A
// folded `pick` (1-based) takes the second place; the displaced sense goes
// back into the fold in source order.
export const foldSenses = (
  senses: readonly CardSense[],
  pick?: number
): { shown: CardSense[]; folded: CardSense[] } => {
  const firstOfEach = senses.filter(
    (sense, i) => senses.findIndex(s => s.pos === sense.pos) === i
  )
  let shown = (
    firstOfEach.length < MAX_SHOWN_SENSES ? senses : firstOfEach
  ).slice(0, MAX_SHOWN_SENSES)
  const picked = senses.find(sense => sense.number === pick)
  if (picked && !shown.includes(picked) && shown.length === MAX_SHOWN_SENSES) {
    shown = [shown[0], picked]
  }
  return { shown, folded: senses.filter(sense => !shown.includes(sense)) }
}

export type RequestSenses = {
  // The exact list the model numbers from 1: part of speech and gloss in
  // English mode, the whole line in zh-Hans mode. Empty when there is none.
  dictionarySenses: string[]
  // Unnumbered context for the list; English only.
  lemmaNote?: string
}

type RequestFields = DictionaryFields & Pick<WordCardData, 'lemmaNote'>

export const requestSenses = (card: RequestFields): RequestSenses => {
  const english = card.explanationLanguage === 'en'
  const dictionarySenses = cardSenses(card).map(sense =>
    english ? `${sense.pos}: ${sense.text}` : sense.text
  )
  return {
    dictionarySenses,
    ...(english && dictionarySenses.length > 0 && card.lemmaNote
      ? { lemmaNote: card.lemmaNote }
      : {}),
  }
}

export const sameSenses = (
  a: readonly string[],
  b: readonly string[]
): boolean => a.length === b.length && a.every((entry, i) => entry === b[i])

// What a reply's pick becomes on the card: kept with the list it was made
// against, and only if the card still lists exactly that.
export const contextPick = (
  card: RequestFields,
  sent: readonly string[],
  sense: number | undefined
): ContextSense | undefined => {
  if (
    sense === undefined ||
    !Number.isInteger(sense) ||
    sense < 1 ||
    sense > sent.length
  )
    return undefined
  return sameSenses(requestSenses(card).dictionarySenses, sent)
    ? { pick: sense, senses: [...sent] }
    : undefined
}
