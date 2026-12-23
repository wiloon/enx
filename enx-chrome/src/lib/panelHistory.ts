// The Side Panel's history list (ADR-023) and the identity of its cards
// (ADR-023 Decision 8): no two sentence cards hold the same sentence, no two
// phrase cards in one scope share a key, and no two word cards in one scope
// share a key and an explanation language (cardId). Every async response is
// written back to the card of its scope and key that still carries the token
// of the request it is waiting on, whatever language that card now holds.

import {
  storageLanguageForResponse,
  type ExplanationLanguage,
} from './assumedExplanationLanguage'
import { contextPick, requestSenses, sameSenses } from './cardSenses'
import type { Sense } from './englishSenses'
import type { SpanPair } from './spanPairs'
import { tokenizeWords } from './wordHighlight'
import { groupWordCards } from './wordPresentation'
import type { PendingSentenceContext, WordData } from '@/types'

export type Status = 'idle' | 'loading' | 'loaded' | 'error'

export type FetchStatus = 'loading' | 'loaded' | 'error'

// The dictionary sense the model picked for a sentence: its 1-based number in
// `senses`, the list of entries the request carried.
export interface ContextSense {
  pick: number
  senses: string[]
}

// Word click in the Side Panel renders as a card (spec §3.9): dictionary
// lookup (getOneWord) and AI contextual translation (translateWordInContext)
// each track their own status -- the card renders progressively, showing
// whichever half resolves first. 'none' means "not applicable". On
// contextStatus: cards created from a page-level word popover lookup
// (ADR-006) have no sentence context to translate against and so must never
// show the "翻译中..."/context text UI at all. On dictionaryStatus: phrase
// cards (ADR-008) -- a 2-5 word selection never has an ECDICT/words entry, so
// they skip the dictionary half entirely and only ever populate context*.
export interface WordCardData {
  // The spelling the card was created with; a reused card keeps it.
  word: string
  // Identity within its scope: wordCardKey or topLevelPhraseCardKey.
  key: string
  // The request this card is waiting on (a panel-wide counter).
  token?: number
  // When the in-flight request was sent (ADR-090 Decision 5): a card still
  // loading 120 s later becomes a Retry error.
  startedAt?: number
  pronunciation?: string
  loadCount?: number
  dictionaryChinese?: string
  // The language the card was looked up in (ADR-138); none recorded means
  // zh-Hans. A card keeps it: switching the preference rewrites no card.
  explanationLanguage?: ExplanationLanguage
  senses?: Sense[]
  lemmaNote?: string
  pronunciationUS?: string
  pronunciationUK?: string
  dictionaryStatus: FetchStatus | 'none'
  // Set when dictionaryStatus is 'error'. The status, code and upgrade flag
  // tell a free user's daily lookup quota (TASK-SPEC §4.2; rendered with an
  // upgrade link) from every other 429, shown in the server's own words
  // (lib/rateLimit.ts).
  dictionaryError?: string
  dictionaryErrorHttpStatus?: number
  dictionaryErrorCode?: string
  dictionaryErrorUpgrade?: boolean
  // The failure was a lost session (#236): the row offers Sign in.
  dictionarySessionExpired?: boolean
  // The failure was an unverified session (#686): Retry and Sign in.
  dictionarySessionUnverified?: boolean
  contextChinese?: string
  // One short clause explaining why contextChinese differs from
  // dictionaryChinese, when the model judged the gap worth flagging. Empty
  // or unset means no explanation was offered (ordinary sense, or the
  // fallback translateWordInContext call was used instead).
  contextWhy?: string
  // A simpler English word or phrase that could replace the looked-up text in
  // this sentence (ADR-103 Decision 3). Set only with an English gloss; unset
  // means none was offered.
  contextSynonym?: string
  // The dictionary sense the model picked for the sentence: its 1-based
  // number in `senses`, the list it was sent. Shown only while the card still
  // lists exactly those senses (ADR-103 Decision 2).
  contextSense?: ContextSense
  // The explanation language contextChinese was written in; none recorded
  // means unknown, and the gloss is not clickable (ADR-103).
  contextLanguage?: ExplanationLanguage
  contextError?: string
  // Set alongside contextError when contextStatus is 'error'. 402 means the
  // AI translation credit balance ran out (TASK-SPEC §4.1).
  contextErrorHttpStatus?: number
  contextSessionExpired?: boolean
  contextSessionUnverified?: boolean
  contextStatus: FetchStatus | 'none'
  // A blank combined gloss is waiting for its first individual request.
  contextFallbackPending?: boolean
  // The text this card's context translation is fetched against, preferred on
  // every retry. Set on top-level cards (no owning sentence to read it from)
  // and on nested cards whose lookup text is not the owning sentence: a word
  // clicked in the restatement or in another card (ADR-103). A nested card
  // without it uses its owning entry's `sentence`.
  contextSentence?: string
  // A nested card a sentence absorbed from the top level (ADR-023 Decision
  // 9): the sentence's Retry puts its failed context back in the combined
  // request, also after a reload.
  absorbed?: boolean
}

// A card in the Side Panel's unified history list (ADR-023): either a
// standalone word/phrase card (top-level, from a page click or a main-page
// phrase drag-select -- ADR-006/008) or a sentence translation, which owns
// its own nested `words` list for anything looked up by selecting text
// inside THIS sentence's own rendered original (ADR-017). Nesting only
// happens for a selection made inside the sentence's own <p> -- a main-page
// lookup never tries to match itself to a history sentence (ADR-023
// Decision B2), so the two origins stay structurally separate.
export interface SentenceEntry {
  kind: 'sentence'
  // sentenceCardId(sentence, language): one card per sentence and language.
  id: string
  token?: number
  // When the in-flight request was sent (ADR-090 Decision 5).
  startedAt?: number
  sentence: string
  // The word the user clicked on the page before opening the panel
  // (ADR-014), marked with the enx-sp-anchor highlight in the rendered
  // original (ADR-053). Empty for a
  // drag-selected sentence (ADR-007) -- no anchor word.
  clickedWord: string
  source?: PendingSentenceContext['source']
  sourceClaimOrder?: number
  status: Status
  chinese: string
  // The explanation language `chinese` was written in (ADR-103); 'en' makes
  // it an English restatement whose words can be looked up.
  chineseLanguage?: ExplanationLanguage
  // The reply's raw span pairs between `sentence` and `chinese` (ADR-103
  // Decision 5); absent on cards saved before they existed.
  pairs?: SpanPair[]
  errorMessage: string
  errorHttpStatus?: number
  sessionExpired?: boolean
  sessionUnverified?: boolean
  words: WordCardData[]
}

export type WordEntry = { kind: 'word' } & WordCardData

export type PanelEntry = WordEntry | SentenceEntry

export const normalizeCardText = (text: string): string =>
  text.trim().replace(/\s+/g, ' ').toLowerCase()

// cyrb53: a short, stable id, so `data-entry-id` selectors stay short.
const hash53 = (text: string): string => {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

// One card per sentence and explanation language (ADR-138). Without a
// language this is the bare id cards stored before the language suffix carry.
export const sentenceCardId = (
  sentence: string,
  language?: ExplanationLanguage
): string =>
  `s-${hash53(normalizeCardText(sentence))}${language ? `\t${language}` : ''}`

// A nested card of any kind, or a top-level word card from a page click.
export const wordCardKey = (word: string): string => normalizeCardText(word)

// A top-level phrase card: its in-context meaning belongs to the sentence it
// was selected in. Normalised text holds no newline, so this never equals a
// wordCardKey.
export const topLevelPhraseCardKey = (
  phrase: string,
  contextSentence: string
): string =>
  `${normalizeCardText(phrase)}\n${normalizeCardText(contextSentence)}`

// The card fields a getOneWord / popover definition fills.
export const cardDefinition = (ecp: WordData) => ({
  pronunciation: ecp.Pronunciation,
  loadCount: ecp.LoadCount,
  dictionaryChinese: ecp.Chinese,
  explanationLanguage: storageLanguageForResponse(ecp.ExplanationLanguage),
  senses: ecp.Senses,
  lemmaNote: ecp.LemmaNote,
  pronunciationUS: ecp.PronunciationUS,
  pronunciationUK: ecp.PronunciationUK,
})

// A word card's identity within its scope. A zh-Hans id is the bare key, as
// is a nested phrase card's; a top-level phrase card is per language too
// (ADR-023 Decision 8, #1892).
export const wordCardId = (
  key: string,
  language: ExplanationLanguage
): string => (language === 'en' ? `${key}\ten` : key)

// The language a word or phrase card is explained in: its own, else the one
// its gloss was recorded in, else zh-Hans for history saved before either
// field existed (ADR-138). A follow-up call on the card asks in this one.
export const wordCardLanguage = (
  card: Pick<WordCardData, 'explanationLanguage' | 'contextLanguage'>
): ExplanationLanguage =>
  card.explanationLanguage ?? card.contextLanguage ?? 'zh-Hans'

export const sentenceCardLanguage = (
  sentence: Pick<SentenceEntry, 'chineseLanguage'>
): ExplanationLanguage => sentence.chineseLanguage ?? 'zh-Hans'

// A top-level phrase key holds a newline (see topLevelPhraseCardKey); a word
// key never does.
const isTopLevelPhraseKey = (key: string): boolean => key.includes('\n')

// A top-level phrase card is one per phrase, sentence and language (ADR-138),
// so its id carries the language like a word card's; a nested phrase lives in
// its sentence's one language and keeps the bare key.
export const cardId = (card: WordCardData): string =>
  card.dictionaryStatus === 'none' && !isTopLevelPhraseKey(card.key)
    ? card.key
    : wordCardId(card.key, card.explanationLanguage ?? 'zh-Hans')

// A card's identity across the whole panel, for state kept outside entries
// (which cards are expanded).
export const panelCardKey = (
  sentenceId: string | undefined,
  id: string
): string => `${sentenceId ?? ''}\n${id}`

// -- Pure helpers over PanelEntry[] -------------------------------------
// `sentenceId === undefined` targets the top-level word/phrase entries;
// `sentenceId` set targets that SentenceEntry's own nested `words`.

export const findSentence = (
  entries: PanelEntry[],
  sentenceId: string
): SentenceEntry | undefined =>
  entries.find(
    (e): e is SentenceEntry => e.kind === 'sentence' && e.id === sentenceId
  )

const scopeCards = (
  entries: PanelEntry[],
  sentenceId: string | undefined
): WordCardData[] =>
  sentenceId === undefined
    ? entries.filter((e): e is WordEntry => e.kind === 'word')
    : (findSentence(entries, sentenceId)?.words ?? [])

export const findCard = (
  entries: PanelEntry[],
  sentenceId: string | undefined,
  id: string
): WordCardData | undefined =>
  scopeCards(entries, sentenceId).find(c => cardId(c) === id)

// The card an in-flight request belongs to. Tokens are unique panel-wide, so
// the language the card had when the request was sent takes no part.
export const findCardByToken = (
  entries: PanelEntry[],
  sentenceId: string | undefined,
  key: string,
  token: number
): WordCardData | undefined =>
  scopeCards(entries, sentenceId).find(
    c => c.key === key && c.token === token
  )

const toFront = <T>(items: T[], index: number): T[] => [
  items[index],
  ...items.slice(0, index),
  ...items.slice(index + 1),
]

// Reorders the card to the front if `id` already exists at this scope
// (reusing its existing data, never re-fetching); otherwise inserts a new
// card built by `makeCard()` at the front.
export const reorderOrInsertCard = (
  entries: PanelEntry[],
  sentenceId: string | undefined,
  id: string,
  makeCard: () => WordCardData
): PanelEntry[] => {
  if (sentenceId === undefined) {
    const index = entries.findIndex(
      e => e.kind === 'word' && cardId(e) === id
    )
    if (index !== -1) return toFront(entries, index)
    return [{ kind: 'word', ...makeCard() }, ...entries]
  }
  return entries.map(e => {
    if (e.kind !== 'sentence' || e.id !== sentenceId) return e
    const index = e.words.findIndex(w => cardId(w) === id)
    if (index !== -1) return { ...e, words: toFront(e.words, index) }
    return { ...e, words: [makeCard(), ...e.words] }
  })
}

// 'kept': already where it belongs. 'above': the match sits above the clicked
// card and stays there. 'dropped': the click's source is gone.
export type ClickPlacement =
  'inserted' | 'moved' | 'kept' | 'above' | 'dropped'

const placeAfter = <T>(
  items: T[],
  idOf: (item: T) => string | undefined,
  sourceId: string | undefined,
  id: string,
  make: () => T
): { items: T[]; placement: ClickPlacement } => {
  let source = -1
  if (sourceId !== undefined) {
    source = items.findIndex(item => idOf(item) === sourceId)
    if (source === -1) return { items, placement: 'dropped' }
  }
  const target = items.findIndex(item => idOf(item) === id)
  const insert = (list: T[], item: T) => [
    ...list.slice(0, source + 1),
    item,
    ...list.slice(source + 1),
  ]
  if (target === -1)
    return { items: insert(items, make()), placement: 'inserted' }
  if (target === source || target === source + 1)
    return { items, placement: 'kept' }
  if (target < source) return { items, placement: 'above' }
  // The match is below the source, so removing it leaves `source` in place.
  const rest = items.filter((_, i) => i !== target)
  return { items: insert(rest, items[target]), placement: 'moved' }
}

// Where a word clicked inside the panel goes (ADR-103 Decision 4): directly
// below the card it was clicked in (`sourceId`, a cardId), or, without one, at
// the top of the sentence card whose own text was clicked.
export const placeClickedCard = (
  entries: PanelEntry[],
  sentenceId: string | undefined,
  sourceId: string | undefined,
  id: string,
  makeCard: () => WordCardData
): { entries: PanelEntry[]; placement: ClickPlacement; flash?: boolean } => {
  if (sentenceId === undefined) {
    if (sourceId === undefined) return { entries, placement: 'dropped' }
    const placed = placeAfter<PanelEntry>(
      entries,
      e => (e.kind === 'word' ? cardId(e) : undefined),
      sourceId,
      id,
      () => ({ kind: 'word', ...makeCard() })
    )
    return { entries: placed.items, placement: placed.placement, flash: placed.placement === 'above' }
  }
  const sentence = findSentence(entries, sentenceId)
  if (!sentence) return { entries, placement: 'dropped' }
  const groups = groupWordCards(sentence.words)
  const source = groups.find(group =>
    group.some(card => cardId(card) === sourceId)
  )
  if (sourceId !== undefined && !source)
    return { entries, placement: 'dropped' }
  const existing = groups.find(group => group.some(card => cardId(card) === id))
  const added = existing ? undefined : makeCard()
  const target =
    existing ??
    groups.find(
      group =>
        group[0].dictionaryStatus !== 'none' && group[0].key === added?.key
    )
  // Decide against visible groups, then change only the target in flat history.
  const placed = placeAfter(
    groups,
    group => cardId(group[0]),
    source && cardId(source[0]),
    target ? cardId(target[0]) : id,
    () => [added!]
  )
  let words = sentence.words
  if (placed.placement === 'moved' || placed.placement === 'inserted') {
    const rest = words.filter(card => !target?.includes(card))
    let index = source ? rest.indexOf(source[0]) + 1 : 0
    while (source?.includes(rest[index])) index++
    words = [
      ...rest.slice(0, index),
      ...(target ?? []),
      ...(added ? [added] : []),
      ...rest.slice(index),
    ]
  } else if (added && target) {
    const index = words.indexOf(target[0]) + 1
    words = [...words.slice(0, index), added, ...words.slice(index)]
  }
  return {
    entries: entries.map(e => (e === sentence ? { ...sentence, words } : e)),
    placement: added ? 'inserted' : placed.placement,
    flash: placed.placement === 'above',
  }
}

// A page popover lookup mirrored into the panel (ADR-006): it carries the
// popover's latest dictionary data, so a top-level card already holding the
// word in that language takes that data as it moves to the front -- a miss the AI fallback
// later defined, or a newer lookup count. A card with a context half (one
// clicked in another card, ADR-103) keeps it, with its request token. Nested
// cards are left alone.
export const upsertPageLookupCard = (
  entries: PanelEntry[],
  card: WordCardData
): PanelEntry[] => {
  const index = entries.findIndex(
    e => e.kind === 'word' && cardId(e) === cardId(card)
  )
  if (index === -1) return [{ kind: 'word', ...card }, ...entries]
  const moved = toFront(entries, index)
  const existing = moved[0] as WordEntry
  const merged: WordEntry = { ...existing, ...card, kind: 'word' }
  if (existing.contextStatus !== 'none') {
    merged.contextStatus = existing.contextStatus
    // The gloss survives a dictionary refresh, and so does its synonym.
    merged.contextSynonym = existing.contextSynonym
  }
  // A pick belongs to the list it was made against.
  if (
    existing.contextSense &&
    !sameSenses(
      existing.contextSense.senses,
      requestSenses(merged).dictionarySenses
    )
  )
    merged.contextSense = undefined
  return [merged, ...moved.slice(1)]
}

// Merges `patch` into the card. With `token` given (a response to the request
// that token started), `target` is the card's key and the card is found by
// token; without one, `target` is its cardId.
export const patchCard = (
  entries: PanelEntry[],
  sentenceId: string | undefined,
  target: string,
  patch: Partial<WordCardData>,
  token?: number
): PanelEntry[] => {
  const card =
    token === undefined
      ? findCard(entries, sentenceId, target)
      : findCardByToken(entries, sentenceId, target, token)
  if (!card) return entries
  if (sentenceId === undefined) {
    return entries.map(e => (e === card ? { ...e, ...patch } : e))
  }
  return entries.map(e =>
    e.kind === 'sentence' && e.id === sentenceId
      ? { ...e, words: e.words.map(w => (w === card ? { ...w, ...patch } : w)) }
      : e
  )
}

// The context answer of the request holding `token`. The card's pick is
// decided in this same update: it is kept only if `sent`, the list the
// request carried, is still exactly what the card lists. Without `sent`
// (a failure, a restart) the pick is cleared.
export const patchContext = (
  entries: PanelEntry[],
  sentenceId: string | undefined,
  key: string,
  token: number,
  fields: Partial<WordCardData>,
  answer?: { sent: readonly string[]; sense: number | undefined }
): PanelEntry[] => {
  const card = findCardByToken(entries, sentenceId, key, token)
  if (!card) return entries
  return patchCard(
    entries,
    sentenceId,
    key,
    {
      ...fields,
      contextSense: answer && contextPick(card, answer.sent, answer.sense),
    },
    token
  )
}

const dropCards = (
  entries: PanelEntry[],
  sentenceId: string | undefined,
  drop: (card: WordCardData) => boolean
): PanelEntry[] => {
  if (sentenceId === undefined) {
    return entries.filter(e => !(e.kind === 'word' && drop(e)))
  }
  return entries.map(e =>
    e.kind === 'sentence' && e.id === sentenceId
      ? { ...e, words: e.words.filter(w => !drop(w)) }
      : e
  )
}

export const removeCard = (
  entries: PanelEntry[],
  sentenceId: string | undefined,
  id: string
): PanelEntry[] => dropCards(entries, sentenceId, c => cardId(c) === id)

// The dictionary answer of the request holding `token`. If it is in another
// language than the card assumed, the card takes it and replaces the older
// card of that identity, whose requests can then write nothing.
export const writeDefinition = (
  entries: PanelEntry[],
  sentenceId: string | undefined,
  key: string,
  token: number,
  patch: Partial<WordCardData>
): PanelEntry[] => {
  const card = findCardByToken(entries, sentenceId, key, token)
  if (!card) return entries
  const id = cardId({ ...card, ...patch })
  const kept =
    id === cardId(card)
      ? entries
      : dropCards(entries, sentenceId, c => c !== card && cardId(c) === id)
  return patchCard(kept, sentenceId, key, patch, token)
}

// After a switch to a signed-in account (#236), no row offers Sign in: each
// signed-out or unverified (#686) row becomes an ordinary failure with
// `message`, and Retry where the row has one.
export const supersedeSessionRows = (
  entries: PanelEntry[],
  message: string
): PanelEntry[] => {
  const card = <C extends WordCardData>(c: C): C => {
    const context = c.contextSessionExpired || c.contextSessionUnverified
    const dictionary =
      c.dictionarySessionExpired || c.dictionarySessionUnverified
    return context || dictionary
      ? {
          ...c,
          ...(context && {
            contextSessionExpired: false,
            contextSessionUnverified: false,
            contextError: message,
            contextErrorHttpStatus: undefined,
          }),
          ...(dictionary && {
            dictionarySessionExpired: false,
            dictionarySessionUnverified: false,
            dictionaryError: message,
            dictionaryErrorHttpStatus: undefined,
            dictionaryErrorCode: undefined,
            dictionaryErrorUpgrade: undefined,
          }),
        }
      : c
  }
  return entries.map(e =>
    e.kind === 'word'
      ? card(e)
      : {
          ...e,
          ...((e.sessionExpired || e.sessionUnverified) && {
            sessionExpired: false,
            sessionUnverified: false,
            errorMessage: message,
            errorHttpStatus: undefined,
          }),
          words: e.words.map(card),
        }
  )
}

// Same token rule as patchCard, for the sentence card itself.
export const patchSentence = (
  entries: PanelEntry[],
  sentenceId: string,
  patch: Partial<SentenceEntry>,
  token?: number
): PanelEntry[] => {
  const entry = findSentence(entries, sentenceId)
  if (!entry || (token !== undefined && entry.token !== token)) return entries
  return entries.map(e => (e === entry ? { ...entry, ...patch } : e))
}

export const moveSentenceToTop = (
  entries: PanelEntry[],
  sentenceId: string
): PanelEntry[] => {
  const index = entries.findIndex(
    e => e.kind === 'sentence' && e.id === sentenceId
  )
  return index === -1 ? entries : toFront(entries, index)
}

// The top-level page-lookup cards a sentence absorbs (ADR-023 Decision 9):
// scanning from the top, up to the first sentence card (the target's own
// included), every page-lookup word card (dictionary loaded, no context) whose
// key matches a word of `sentence` -- tokenized as page clicks are -- and is in
// the current explanation language. Returned in their top-level order; phrase
// cards, scoped cards and cards beyond the window are never touched.
export const absorbablePageCards = (
  entries: PanelEntry[],
  sentence: string,
  language: ExplanationLanguage
): WordEntry[] => {
  const keys = new Set(tokenizeWords(sentence).map(t => wordCardKey(t.word)))
  const found: WordEntry[] = []
  for (const entry of entries) {
    if (entry.kind === 'sentence') break
    if (
      entry.dictionaryStatus === 'loaded' &&
      entry.contextStatus === 'none' &&
      keys.has(entry.key) &&
      cardId(entry) === wordCardId(entry.key, language)
    )
      found.push(entry)
  }
  return found
}

// -- Request timeout (ADR-090 Decision 5) ---------------------------------

export const PANEL_REQUEST_TIMEOUT_MS = 120_000
export const PANEL_TIMEOUT_ERROR_MESSAGE =
  'Request timed out. Click Retry to try again.'

export const isCardLoading = (card: WordCardData): boolean =>
  card.dictionaryStatus === 'loading' || card.contextStatus === 'loading'

const timedOutCard = <C extends WordCardData>(
  card: C,
  now: number,
  timeoutMs: number
): C => {
  if (
    !isCardLoading(card) ||
    card.startedAt === undefined ||
    now - card.startedAt < timeoutMs
  )
    return card
  return {
    ...card,
    ...(card.dictionaryStatus === 'loading'
      ? {
          dictionaryStatus: 'error' as const,
          dictionaryError: PANEL_TIMEOUT_ERROR_MESSAGE,
          dictionaryErrorHttpStatus: undefined,
          dictionaryErrorCode: undefined,
          dictionaryErrorUpgrade: undefined,
        }
      : {}),
    ...(card.contextStatus === 'loading'
      ? {
          contextStatus: 'error' as const,
          contextSense: undefined,
          contextSynonym: undefined,
          contextError: PANEL_TIMEOUT_ERROR_MESSAGE,
          contextErrorHttpStatus: undefined,
        }
      : {}),
    token: undefined,
    startedAt: undefined,
    ...(card.contextFallbackPending && { contextFallbackPending: undefined }),
  }
}

// Turns every card still loading `timeoutMs` after its startedAt into the
// ordinary error/Retry state and clears its token, so a late response is
// dropped by the token rule. Returns the same array when nothing timed out.
export const sweepTimedOut = (
  entries: PanelEntry[],
  now: number,
  timeoutMs: number = PANEL_REQUEST_TIMEOUT_MS
): PanelEntry[] => {
  let changed = false
  const next = entries.map((entry): PanelEntry => {
    let result: PanelEntry = entry
    if (entry.kind === 'sentence') {
      let sentence: SentenceEntry = entry
      if (
        entry.status === 'loading' &&
        entry.startedAt !== undefined &&
        now - entry.startedAt >= timeoutMs
      ) {
        sentence = {
          ...entry,
          status: 'error',
          errorMessage: PANEL_TIMEOUT_ERROR_MESSAGE,
          errorHttpStatus: undefined,
          token: undefined,
          startedAt: undefined,
        }
      }
      const words = sentence.words.map(w => timedOutCard(w, now, timeoutMs))
      if (words.some((w, i) => w !== sentence.words[i])) {
        sentence = { ...sentence, words }
      }
      result = sentence
    } else {
      result = timedOutCard(entry, now, timeoutMs)
    }
    if (result !== entry) changed = true
    return result
  })
  return changed ? next : entries
}

// The earliest startedAt among loading cards, for the sweep timer.
export const earliestLoadingStartedAt = (
  entries: PanelEntry[]
): number | undefined => {
  let earliest: number | undefined
  const see = (at: number | undefined) => {
    if (at !== undefined && (earliest === undefined || at < earliest))
      earliest = at
  }
  for (const entry of entries) {
    if (entry.kind === 'sentence') {
      if (entry.status === 'loading') see(entry.startedAt)
      for (const w of entry.words) if (isCardLoading(w)) see(w.startedAt)
    } else if (isCardLoading(entry)) {
      see(entry.startedAt)
    }
  }
  return earliest
}
