// ADR-090: the Side Panel's card list lives in chrome.storage.session, one
// copy per reading tab, shared by every panel document of that tab. Every
// write is a locked read-modify-write that returns the committed request
// plan (or none): allocation of tokens, retry decisions and card transitions
// all happen here, on the state read under the lock. I/O enters through the
// constructor.

import {
  PANEL_REQUEST_TIMEOUT_MS,
  absorbablePageCards,
  cardDefinition,
  cardId,
  findCard,
  findCardByToken,
  findSentence,
  isCardLoading,
  isServerPinId,
  moveSentenceToTop,
  patchCard,
  patchSentence,
  placeClickedCard,
  removeCard,
  reorderOrInsertCard,
  sentenceCardId,
  sentenceCardLanguage,
  sweepTimedOut,
  topLevelPhraseCardKey,
  upsertPageLookupCard,
  wordCardId,
  wordCardKey,
  wordCardLanguage,
  type PanelEntry,
  type SentenceEntry,
  type WordCardData,
} from './panelHistory'
import { contextPick, requestSenses } from './cardSenses'
import { dictionaryDefinition } from './dictionaryDefinition'
import type { ExplanationLanguage } from './assumedExplanationLanguage'
import { explanationLanguageField } from './explanationLanguage'
import type { SentencePinReply, SentencePinSession } from './messageContract'
import { hasCapturedSentenceDocument, validatedSentenceSource } from './readingAnchor'
import type { SpanPair } from './spanPairs'

export const PANEL_HISTORY_KEY_PREFIX = 'enx-panel-history'
export const PANEL_HISTORY_MAX_ENTRIES = 100
export const PANEL_HISTORY_MAX_CLAIMS = 20
export const PANEL_HISTORY_UNDO_MS = 5000

export const panelHistoryKey = (tabId: number): string =>
  `${PANEL_HISTORY_KEY_PREFIX}:${tabId}`

export const panelHistoryLockName = (tabId: number): string =>
  panelHistoryKey(tabId)

export type StoredCleared = {
  generation: number
  entries: PanelEntry[]
  expiresAt: number
}

export type StoredPanelHistory = {
  entries: PanelEntry[]
  cleared: StoredCleared | null
  nextToken: number
  sourceClaimOrder?: number
  claimedSentenceEventIds: string[]
  claimedPageWordEventIds: string[]
  clearGeneration: number
}

export const emptyPanelHistory = (): StoredPanelHistory => ({
  entries: [],
  cleared: null,
  nextToken: 0,
  sourceClaimOrder: 0,
  claimedSentenceEventIds: [],
  claimedPageWordEventIds: [],
  clearGeneration: 0,
})

export type CombinedWordRequest = {
  key: string
  word: string
  token: number
  dictionaryDefinition: string
  // The exact list sent with this word, for checking the model's pick.
  dictionarySenses: string[]
  lemmaNote?: string
}

// Every request may carry `explanationLanguage`: the language of the card the
// request is made for, sent to the API as it is (ADR-146 Decision 3). A new
// top-level card leaves it out and is asked in the assumed language.
type InLanguage = { explanationLanguage?: ExplanationLanguage }

export type PlannedRequest =
  | ({
      type: 'translateSentence'
      sentenceId: string
      sentence: string
      token: number
    } & InLanguage)
  | ({
      // One AI call for the sentence and the word cards it absorbed
      // (ADR-023 Decision 9); each carries its own token.
      type: 'translateSentenceWithWords'
      sentenceId: string
      sentence: string
      token: number
      words: CombinedWordRequest[]
    } & InLanguage)
  | ({
      type: 'fetchWordContext'
      word: string
      sentence: string
      sentenceId: string | undefined
      key: string
      token: number
      counts: boolean
    } & InLanguage)
  | ({
      type: 'fetchContextTranslation'
      word: string
      sentence: string
      sentenceId: string | undefined
      key: string
      token: number
      dictionaryDefinition?: string
      // The exact list sent with the request; absent when none applies.
      dictionarySenses?: string[]
      lemmaNote?: string
    } & InLanguage)
  | ({
      type: 'fetchDictionary'
      word: string
      sentenceId: string | undefined
      key: string
      token: number
    } & InLanguage)

export type TransactionOutcome = {
  /** False when the tab is gone or the storage write failed. */
  committed: boolean
  plan: PlannedRequest[]
  state: StoredPanelHistory
}

export type SessionStorageArea = {
  get: (key: string) => Promise<StoredPanelHistory | undefined>
  set: (key: string, value: StoredPanelHistory) => Promise<void>
  remove: (key: string) => Promise<void>
}

export type LockRequest = <T>(
  name: string,
  callback: () => Promise<T>
) => Promise<T>

export type PanelHistoryStoreDeps = {
  storage: SessionStorageArea
  requestLock: LockRequest
  tabExists: (tabId: number) => Promise<boolean>
  now: () => number
  /** Test seam: shortens the 120 s request timeout (ADR-090 Decision 5). */
  requestTimeoutMs?: number
}

export type Mutator<Input = void> = (
  state: StoredPanelHistory,
  now: number,
  input: Input
) => {
  /** Return the received state object itself for "nothing to change". */
  state: StoredPanelHistory
  plan?: PlannedRequest[]
  /** Start a continuation after the write, while the history lock is held. */
  afterWrite?: () => void
}

type Draft = { state: StoredPanelHistory; plan: PlannedRequest[] }

function patchRetainedEntries(
  state: StoredPanelHistory,
  update: (entries: PanelEntry[]) => PanelEntry[]
): StoredPanelHistory {
  const entries = update(state.entries)
  const clearedEntries = state.cleared && update(state.cleared.entries)
  const cleared = state.cleared && clearedEntries && clearedEntries !== state.cleared.entries
    ? { ...state.cleared, entries: clearedEntries }
    : state.cleared
  return entries === state.entries && cleared === state.cleared
    ? state
    : { ...state, entries, cleared }
}

function confirmedPin(entry: PanelEntry, tabId: number, login: SentencePinSession) {
  if (entry.kind !== 'sentence' || entry.sourceClaimOrder === undefined ||
      entry.source?.tabId !== tabId || entry.source.owner !== login.owner) return
  const pin = entry.pin
  if (pin?.request.binding !== login.binding || !pin.reply?.ok || !isServerPinId(pin.reply.pinId)) return
  return {
    claim: entry.sourceClaimOrder,
    pinId: pin.reply.pinId,
    requestId: pin.request.requestId,
    startedAt: pin.startedAt,
  }
}

const expireCleared = (
  state: StoredPanelHistory,
  now: number
): StoredPanelHistory => {
  if (!state.cleared) return state
  if (state.cleared.expiresAt > now) return state
  return { ...state, cleared: null }
}

const pushClaim = (ids: string[], eventId: string): string[] => {
  const next = [...ids.filter(id => id !== eventId), eventId]
  return next.slice(-PANEL_HISTORY_MAX_CLAIMS)
}

const allocateToken = (
  state: StoredPanelHistory
): { state: StoredPanelHistory; token: number } => {
  const token = state.nextToken + 1
  return { state: { ...state, nextToken: token }, token }
}

const trimToCap = (entries: PanelEntry[]): PanelEntry[] =>
  entries.length <= PANEL_HISTORY_MAX_ENTRIES
    ? entries
    : entries.slice(0, PANEL_HISTORY_MAX_ENTRIES)

const isFailedCard = (card: WordCardData): boolean =>
  card.contextStatus === 'error' || card.dictionaryStatus === 'error'

// Retries a failed word/phrase card with a new token: the context half alone
// when the dictionary half is done (or never applies), otherwise the whole
// dictionary-first chain.
const retryCard = (
  state: StoredPanelHistory,
  sentenceId: string | undefined,
  card: WordCardData,
  sentence: string,
  now: number
): Draft => {
  const alloc = allocateToken(state)
  const token = alloc.token
  const contextOnly =
    card.dictionaryStatus === 'none' || card.dictionaryStatus === 'loaded'
  const entries = patchCard(alloc.state.entries, sentenceId, cardId(card), {
    token,
    startedAt: now,
    contextStatus: 'loading',
    contextSense: undefined,
    contextSynonym: undefined,
    contextError: undefined,
    contextErrorHttpStatus: undefined,
    contextSessionExpired: false,
    contextSessionUnverified: false,
    ...(contextOnly
      ? {}
      : {
          dictionaryStatus: 'loading' as const,
          dictionaryError: undefined,
          dictionarySessionExpired: false,
          dictionarySessionUnverified: false,
        }),
  })
  // A card looked up from other text than its sentence keeps that context.
  const context = card.contextSentence ?? sentence
  const explanationLanguage = wordCardLanguage(card)
  const request: PlannedRequest = contextOnly
    ? {
        type: 'fetchContextTranslation',
        word: card.word,
        sentence: context,
        sentenceId,
        key: card.key,
        token,
        explanationLanguage,
        dictionaryDefinition:
          card.dictionaryStatus === 'loaded'
            ? dictionaryDefinition(card)
            : undefined,
        ...(card.dictionaryStatus === 'loaded' && requestSenses(card)),
      }
    : {
        type: 'fetchWordContext',
        word: card.word,
        sentence: context,
        sentenceId,
        key: card.key,
        token,
        counts: false,
        explanationLanguage,
      }
  return { state: { ...alloc.state, entries }, plan: [request] }
}

const combinedWord = (
  card: WordCardData,
  token: number
): CombinedWordRequest => ({
  key: card.key,
  word: card.word,
  token,
  dictionaryDefinition: dictionaryDefinition(card) ?? '',
  ...requestSenses(card),
})

// An absorbed card whose context failed with its dictionary half loaded goes
// back into the sentence's combined request (Retry, errored resend).
const isRetryableAbsorbed = (card: WordCardData): boolean =>
  card.absorbed === true &&
  card.contextStatus === 'error' &&
  card.dictionaryStatus === 'loaded' &&
  !isCardLoading(card)

// Gives each card a new token and puts its context back to loading.
const restartAbsorbed = (
  start: StoredPanelHistory,
  sentenceId: string,
  cards: WordCardData[],
  now: number,
  language: ExplanationLanguage
): { state: StoredPanelHistory; words: CombinedWordRequest[] } => {
  let state = start
  const words: CombinedWordRequest[] = []
  for (const card of cards) {
    if (!isRetryableAbsorbed(card) || wordCardLanguage(card) !== language) continue
    const alloc = allocateToken(state)
    state = {
      ...alloc.state,
      entries: patchCard(alloc.state.entries, sentenceId, cardId(card), {
        token: alloc.token,
        startedAt: now,
        contextStatus: 'loading',
        contextSense: undefined,
        contextSynonym: undefined,
        contextError: undefined,
        contextErrorHttpStatus: undefined,
        contextSessionExpired: false,
        contextSessionUnverified: false,
      }),
    }
    words.push(combinedWord(card, alloc.token))
  }
  return { state, words }
}

export type SentenceEventInput = {
  eventId: string
  sentence: string
  word: string
  phrase?: string
  source?: import('@/types').PendingSentenceContext['source']
  wordStates?: Record<string, import('@/types').WordData>
  // The page's explanation language when the popover sent one (ADR-146
  // Decision 3); without it the card is in the assumed language.
  explanationLanguage?: ExplanationLanguage
}

// The background's assumed language for a new card (ADR-138). It is asked
// inside the history lock, so a Clear pressed meanwhile queues behind the
// action instead of overtaking it.
export type LanguageQuery = () => Promise<ExplanationLanguage>

const assumeChinese: LanguageQuery = async () => 'zh-Hans'

export type PageWordEventInput = {
  eventId: string
  word: string
  ecp: import('@/types').WordData
  // The popover re-read after an explanation-language switch, not a lookup.
  reread?: boolean
}

// The card a claim in `language` lands on: the card with the language's own
// id, else a legacy bare-id card that belongs to that language.
const claimedSentenceId = (
  entries: PanelEntry[],
  sentence: string,
  language: ExplanationLanguage,
  assumed: ExplanationLanguage
): string => {
  const own = sentenceCardId(sentence, language)
  if (findSentence(entries, own)) return own
  const bare = findSentence(entries, sentenceCardId(sentence))
  if (bare && (bare.chineseLanguage ?? assumed) === language) return bare.id
  return own
}

const claimSentence = (
  start: StoredPanelHistory,
  event: SentenceEventInput,
  assumed: ExplanationLanguage,
  now: number
): Draft => {
  const language = event.explanationLanguage ?? assumed
  if (start.claimedSentenceEventIds.includes(event.eventId)) {
    return { state: start, plan: [] }
  }
  let state: StoredPanelHistory = {
    ...start,
    claimedSentenceEventIds: pushClaim(
      start.claimedSentenceEventIds,
      event.eventId
    ),
  }
  const plan: PlannedRequest[] = []

  if (event.phrase) {
    const keyForPhrase = topLevelPhraseCardKey(event.phrase, event.sentence)
    const phraseId = wordCardId(keyForPhrase, language)
    const existing = findCard(state.entries, undefined, phraseId)
    if (existing) {
      state = {
        ...state,
        entries: reorderOrInsertCard(
          state.entries,
          undefined,
          phraseId,
          () => existing
        ),
      }
      if (existing.contextStatus === 'error' && !isCardLoading(existing)) {
        const retried = retryCard(
          state,
          undefined,
          existing,
          event.sentence,
          now
        )
        state = retried.state
        plan.push(...retried.plan)
      }
    } else {
      const alloc = allocateToken(state)
      state = {
        ...alloc.state,
        entries: trimToCap(
          reorderOrInsertCard(
            alloc.state.entries,
            undefined,
            phraseId,
            () => ({
              word: event.phrase!,
              key: keyForPhrase,
              token: alloc.token,
              startedAt: now,
              explanationLanguage: language,
              dictionaryStatus: 'none',
              contextStatus: 'loading',
              contextSentence: event.sentence,
            })
          )
        ),
      }
      plan.push({
        type: 'fetchContextTranslation',
        word: event.phrase,
        sentence: event.sentence,
        sentenceId: undefined,
        key: keyForPhrase,
        token: alloc.token,
        // Only an explicit page language overrides the server's preference.
        ...explanationLanguageField(event.explanationLanguage),
      })
    }
  } else {
    const sourceClaimOrder = (state.sourceClaimOrder ?? 0) + 1
    state = { ...state, sourceClaimOrder }
    const sourceState = { source: event.source, sourceClaimOrder, pin: undefined }
    const id = claimedSentenceId(
      state.entries,
      event.sentence,
      language,
      assumed
    )
    const anchorWord = event.word?.trim() || ''
    const clickedWord = anchorWord.toLowerCase()
    const anchorKey = wordCardKey(clickedWord)
    // The sentence's own language rules every card this event touches: the
    // absorbed words, the anchor and its requests (ADR-146 Decision 3). Only a
    // new sentence takes the event's language.
    const found = findSentence(state.entries, id)
    const sentenceLanguage = found ? sentenceCardLanguage(found) : language
    const anchorId = wordCardId(anchorKey, sentenceLanguage)
    const needsSentence = !found || found.status === 'error'

    // An errored resend puts the failed absorbed words back into the one
    // combined request, next to the newly absorbed ones.
    const restarted: CombinedWordRequest[] = []
    const errored = findSentence(state.entries, id)
    if (errored && needsSentence) {
      const again = restartAbsorbed(
        state,
        id,
        errored.words,
        now,
        sentenceLanguage
      )
      state = again.state
      restarted.push(...again.words)
    }
    const existing = findSentence(state.entries, id)
    // A request for a card that already exists is a follow-up and names its
    // language; a new sentence is asked in the assumed one.
    const asked = explanationLanguageField(existing ? sentenceLanguage : undefined)
    const nestedIds = new Set(existing?.words.map(cardId))
    const nestedAnchor = clickedWord
      ? existing?.words.find(w => cardId(w) === anchorId)
      : undefined

    // The window above the first sentence card: matching cards leave the top
    // level; one the sentence already holds is dropped without copying data.
    const reach = absorbablePageCards(
      state.entries,
      event.sentence,
      sentenceLanguage
    )
    const leaving = new Set<PanelEntry>(reach)
    const absorbedCards: WordCardData[] = []
    for (const card of reach) {
      if (nestedIds.has(cardId(card))) continue
      const alloc = allocateToken(state)
      state = alloc.state
      absorbedCards.push({
        word: card.word,
        key: card.key,
        token: alloc.token,
        startedAt: now,
        pronunciation: card.pronunciation,
        loadCount: card.loadCount,
        dictionaryChinese: card.dictionaryChinese,
        explanationLanguage: card.explanationLanguage,
        senses: card.senses,
        lemmaNote: card.lemmaNote,
        pronunciationUS: card.pronunciationUS,
        pronunciationUK: card.pronunciationUK,
        dictionaryStatus: card.dictionaryStatus,
        contextStatus: 'loading',
        absorbed: true,
      })
    }

    let sentenceToken: number | undefined
    if (needsSentence) {
      const alloc = allocateToken(state)
      state = alloc.state
      sentenceToken = alloc.token
    }

    // Anchor first, then the absorbed cards in their prior top-level order,
    // then whatever the sentence already held.
    const words = [...absorbedCards, ...(existing?.words ?? [])]
    const anchorAt = clickedWord
      ? words.findIndex(w => cardId(w) === anchorId)
      : -1
    const ordered =
      anchorAt > 0
        ? [
            words[anchorAt],
            ...words.slice(0, anchorAt),
            ...words.slice(anchorAt + 1),
          ]
        : words

    const rest = state.entries.filter(e => !leaving.has(e))
    if (!existing) {
      state = {
        ...state,
        entries: trimToCap([
          {
            kind: 'sentence',
            id,
            token: sentenceToken,
            startedAt: now,
            sentence: event.sentence,
            clickedWord,
            ...sourceState,
            status: 'loading',
            chinese: '',
            chineseLanguage: language,
            errorMessage: '',
            errorHttpStatus: undefined,
            words: ordered,
          },
          ...rest,
        ]),
      }
    } else {
      state = {
        ...state,
        entries: patchSentence(moveSentenceToTop(rest, id), id, {
          ...sourceState,
          ...(clickedWord ? { clickedWord } : {}),
          ...(sentenceToken === undefined
            ? {}
            : {
                token: sentenceToken,
                startedAt: now,
                status: 'loading' as const,
                errorMessage: '',
              }),
          words: ordered,
        }),
      }
    }

    // By token: the sentence may hold one word in both languages.
    const participants = new Set([
      ...restarted.map(w => w.token),
      ...absorbedCards.map(w => w.token),
    ])
    // Existing sentences keep their language, including on an explicit resend.
    const requestLanguage = existing ? asked : explanationLanguageField(event.explanationLanguage)
    if (sentenceToken !== undefined) {
      const combined = ordered
        .filter(w => participants.has(w.token))
        .map(w => combinedWord(w, w.token!))
      plan.push(
        combined.length === 0
          ? {
              type: 'translateSentence',
              sentenceId: id,
              sentence: event.sentence,
              token: sentenceToken,
              ...requestLanguage,
            }
          : {
              type: 'translateSentenceWithWords',
              sentenceId: id,
              sentence: event.sentence,
              token: sentenceToken,
              words: combined,
              ...requestLanguage,
            }
      )
    } else {
      // The sentence's own request is left alone: each newly absorbed word
      // asks for its context on its own.
      for (const card of absorbedCards) {
        plan.push({
          type: 'fetchContextTranslation',
          word: card.word,
          sentence: event.sentence,
          sentenceId: id,
          key: card.key,
          token: card.token!,
          ...asked,
          dictionaryDefinition: dictionaryDefinition(card),
          ...requestSenses(card),
        })
      }
    }

    if (nestedAnchor) {
      if (
        isFailedCard(nestedAnchor) &&
        !isCardLoading(nestedAnchor) &&
        !participants.has(nestedAnchor.token)
      ) {
        const retried = retryCard(state, id, nestedAnchor, event.sentence, now)
        state = retried.state
        plan.push(...retried.plan)
      }
    } else if (absorbedCards.some(c => cardId(c) === anchorId)) {
      // Already planned above.
    } else if (anchorWord) {
      const existingAnchor = findCard(state.entries, id, anchorId)
      if (!existingAnchor) {
        const alloc = allocateToken(state)
        state = {
          ...alloc.state,
          entries: reorderOrInsertCard(
            alloc.state.entries,
            id,
            anchorId,
            () => ({
              word: clickedWord,
              key: anchorKey,
              explanationLanguage: sentenceLanguage,
              token: alloc.token,
              startedAt: now,
              dictionaryStatus: 'loading',
              contextStatus: 'loading',
            })
          ),
        }
        plan.push({
          type: 'fetchWordContext',
          word: clickedWord,
          sentence: event.sentence,
          sentenceId: id,
          key: anchorKey,
          token: alloc.token,
          counts: false,
          ...asked,
        })
      }
    }
  }

  // New content discards an open Undo window (same as PanelHistorySession.update).
  if (state.entries.length > 0 && state.cleared) {
    state = { ...state, cleared: null }
  }
  return { state, plan }
}

export type CombinedPlan = Extract<
  PlannedRequest,
  { type: 'translateSentenceWithWords' }
>

export type CombinedResponse =
  | {
      success: true
      chinese: string
      words: {
        word: string
        chinese: string
        why: string
        sense?: number
        synonym?: string
      }[]
      // The language of `chinese` and of every gloss (ADR-103).
      explanationLanguage?: ExplanationLanguage
      pairs?: SpanPair[]
    }
  | {
      success: false
      error?: string
      status?: number
      sessionExpired?: boolean
      sessionUnverified?: boolean
    }

type FallbackRequest = Extract<
  PlannedRequest,
  { type: 'fetchContextTranslation' }
>

// Moves the sentence card (with the words it holds) to the id
// of the language the reply reports, merging into a card already holding that
// id. A stale or already-consistent plan changes nothing.
const rekeySentence = (
  entries: PanelEntry[],
  plan: { sentenceId: string; token: number },
  language: ExplanationLanguage | undefined
): { entries: PanelEntry[]; sentenceId: string } => {
  const unchanged = { entries, sentenceId: plan.sentenceId }
  const card = findSentence(entries, plan.sentenceId)
  if (!card || !language || card.token !== plan.token) return unchanged
  const claimed = card.chineseLanguage
  const id = sentenceCardId(card.sentence, language)
  if (!claimed || claimed === language || id === card.id) return unchanged
  // A word keeps the language its dictionary data is in; only its place moves.
  const moved = card.words
  const movedIds = new Set(moved.map(cardId))
  const other = findSentence(entries, id)
  const sourceState =
    other && (other.sourceClaimOrder ?? 0) > (card.sourceClaimOrder ?? 0)
      ? { source: other.source, sourceClaimOrder: other.sourceClaimOrder, pin: other.pin }
      : {}
  const words = [
    ...moved,
    ...(other?.words ?? []).filter(w => !movedIds.has(cardId(w))),
  ]
  return {
    entries: entries
      .filter(e => e === card || e.kind !== 'sentence' || e.id !== id)
      .map(e => (e === card ? { ...card, ...sourceState, id, words } : e)),
    sentenceId: id,
  }
}

// Writes a plain sentence reply (no absorbed words) under the id of the
// language it reports, like the combined path does.
export const patchSentenceReply = (
  entries: PanelEntry[],
  sentenceId: string,
  token: number,
  fields: Partial<SentenceEntry>
): PanelEntry[] => {
  const { entries: start, sentenceId: id } = rekeySentence(
    entries,
    { sentenceId, token },
    fields.chineseLanguage
  )
  return patchSentence(start, id, fields, token)
}

// Writes one combined result into `entries`. The sentence and every word
// check their own token, so a stale sentence never blocks a current word.
// A word the response left without a gloss is returned as an individual
// request carrying its existing token (`refresh` re-records its startedAt).
const applyCombined = (
  initial: PanelEntry[],
  initialPlan: CombinedPlan,
  response: CombinedResponse,
  now: number,
  refresh: boolean
): { entries: PanelEntry[]; fallbacks: FallbackRequest[] } => {
  // The card follows the language the reply reports (a send without an
  // override was claimed under the assumed one).
  const { entries: start, sentenceId } = response.success
    ? rekeySentence(initial, initialPlan, response.explanationLanguage)
    : { entries: initial, sentenceId: initialPlan.sentenceId }
  const plan: CombinedPlan = { ...initialPlan, sentenceId }
  const failure = response.success ? undefined : response
  const message = failure?.error || 'Translation service unavailable'
  let entries = patchSentence(
    start,
    plan.sentenceId,
    response.success
      ? {
          chinese: response.chinese,
          // A reply that names no language leaves the one stored at creation.
          ...(response.explanationLanguage && {
            chineseLanguage: response.explanationLanguage,
          }),
          pairs: response.pairs ?? [],
          status: 'loaded',
          sessionExpired: false,
          sessionUnverified: false,
        }
      : {
          errorMessage: message,
          errorHttpStatus: failure?.status,
          sessionExpired: failure?.sessionExpired === true,
          sessionUnverified: failure?.sessionUnverified === true,
          status: 'error',
        },
    plan.token
  )
  const glosses = new Map<
    string,
    { chinese: string; why: string; sense?: number; synonym?: string }
  >()
  if (response.success) {
    for (const g of response.words) {
      const key = wordCardKey(g.word)
      if (g.chinese?.trim() && !glosses.has(key)) glosses.set(key, g)
    }
  }
  const sentence = findSentence(entries, plan.sentenceId)
  const fallbacks: FallbackRequest[] = []
  for (const request of plan.words) {
    const card = findCardByToken(
      entries,
      plan.sentenceId,
      request.key,
      request.token
    )
    if (!card) continue
    const write = (patch: Partial<WordCardData>) => {
      entries = patchCard(
        entries,
        plan.sentenceId,
        request.key,
        patch,
        request.token
      )
    }
    const gloss = glosses.get(request.key)
    if (failure) {
      write({
        contextStatus: 'error',
        contextChinese: undefined,
        contextWhy: undefined,
        contextSense: undefined,
        contextSynonym: undefined,
        contextError: message,
        contextErrorHttpStatus: failure.status,
        contextSessionExpired: failure.sessionExpired === true,
        contextSessionUnverified: failure.sessionUnverified === true,
      })
    } else if (gloss) {
      write({
        contextStatus: 'loaded',
        contextChinese: gloss.chinese,
        contextWhy: gloss.why || undefined,
        contextSynonym: gloss.synonym || undefined,
        // Checked against the card as this same update finds it.
        // The API sends one entry per word, the first in plan order, so the
        // pick indexes that entry's senses even on a second-language card.
        contextSense: contextPick(
          card,
          (plan.words.find(w => w.key === request.key) ?? request)
            .dictionarySenses,
          gloss.sense
        ),
        contextLanguage: response.success
          ? response.explanationLanguage
          : undefined,
        contextError: undefined,
        contextErrorHttpStatus: undefined,
        contextSessionExpired: false,
        contextSessionUnverified: false,
      })
    } else if (sentence) {
      write({
        contextFallbackPending: true,
        ...(refresh && { startedAt: now }),
      })
      fallbacks.push({
        type: 'fetchContextTranslation',
        word: card.word,
        sentence: sentence.sentence,
        sentenceId: plan.sentenceId,
        key: request.key,
        token: request.token,
        // The word's own language is the sentence request's (ADR-146).
        explanationLanguage: wordCardLanguage(card),
        dictionaryDefinition: request.dictionaryDefinition,
        dictionarySenses: request.dictionarySenses,
        ...(request.lemmaNote && { lemmaNote: request.lemmaNote }),
      })
    }
  }
  return { entries, fallbacks }
}

export function createPanelHistoryStore(deps: PanelHistoryStoreDeps) {
  const timeoutMs = deps.requestTimeoutMs ?? PANEL_REQUEST_TIMEOUT_MS

  const read = async (tabId: number): Promise<StoredPanelHistory> => {
    const raw = await deps.storage.get(panelHistoryKey(tabId))
    return expireCleared(raw ?? emptyPanelHistory(), deps.now())
  }

  // One locked read-modify-write. The state the mutator sees is the stored
  // one with an expired Undo stash dropped and timed-out loading cards swept
  // (ADR-090 Decisions 5 and 7). A failed write commits nothing: no plan, the
  // error is logged, and the caller's event stays unclaimed.
  const transact = <Input = void>(
    tabId: number,
    mutator: Mutator<Input>,
    query?: () => Promise<Input>
  ): Promise<TransactionOutcome> =>
    deps.requestLock(panelHistoryLockName(tabId), async () => {
      const input = (query ? await query() : undefined) as Input
      const key = panelHistoryKey(tabId)
      const now = deps.now()
      const base = (await deps.storage.get(key)) ?? emptyPanelHistory()
      // Recover the high-water mark before any mutation can discard ordered cards.
      const sourceClaimOrder = Math.max(
        base.sourceClaimOrder ?? 0,
        ...[...base.entries, ...(base.cleared?.entries ?? [])].map(entry =>
          entry.kind === 'sentence' ? (entry.sourceClaimOrder ?? 0) : 0
        )
      )
      let state = expireCleared(
        sourceClaimOrder > (base.sourceClaimOrder ?? 0)
          ? { ...base, sourceClaimOrder }
          : base,
        now
      )
      const swept = sweepTimedOut(state.entries, now, timeoutMs)
      if (swept !== state.entries) state = { ...state, entries: swept }

      const drafted = mutator(state, now, input)
      if (drafted.state === state && state === base) {
        return { committed: true, plan: [], state }
      }
      if (!(await deps.tabExists(tabId))) {
        return { committed: false, plan: [], state: base }
      }
      // The cap is applied where a mutator inserts a top-level card, not here:
      // a click-in-card insertion may leave one extra (ADR-103 Decision 4).
      const next = drafted.state
      try {
        await deps.storage.set(key, next)
      } catch {
        console.error('panelHistoryStore: failed to write panel history')
        return { committed: false, plan: [], state: base }
      }
      drafted.afterWrite?.()
      return { committed: true, plan: drafted.plan ?? [], state: next }
    })

  const fromDraft = (draft: Draft) => draft

  return {
    read,
    transact,

    /** Mount / timer sweep: persists timed-out cards as error (Decision 5). */
    sweep: (tabId: number) => transact(tabId, state => ({ state })),

    refreshSentencePins: async (
      tabId: number,
      login: SentencePinSession,
      session: () => Promise<SentencePinSession | null>,
      list: (binding: string) => Promise<string[] | null | undefined>
    ) => {
      // Take the snapshot under the same lock as save, Clear and Undo.
      const { state } = await transact(tabId, state => ({ state }))
      const captured = new Map(
        [...state.entries, ...(state.cleared?.entries ?? [])].flatMap(entry => {
          const pin = confirmedPin(entry, tabId, login)
          return pin ? [[pin.claim, pin] as const] : []
        })
      )
      if (!captured.size) return
      const ids = await list(login.binding).catch(() => null)
      if (!Array.isArray(ids) || !ids.every(isServerPinId)) return
      const present = new Set(ids)
      await transact(tabId, (state, _now, current) => {
        if (current?.binding !== login.binding || current.owner !== login.owner) return { state }
        return {
          state: patchRetainedEntries(state, entries => {
            let changed = false
            const reconciled = entries.map(entry => {
              const pin = confirmedPin(entry, tabId, login)
              if (!pin || present.has(pin.pinId)) return entry
              const before = captured.get(pin.claim)
              if (before?.requestId !== pin.requestId || before.startedAt !== pin.startedAt ||
                  before.pinId !== pin.pinId) return entry
              changed = true
              return { ...entry, pin: undefined }
            })
            return changed ? reconciled : entries
          }),
        }
      }, session)
    },

    saveSentencePin: async (
      tabId: number,
      id: string,
      claim: number,
      binding: string,
      session: () => Promise<SentencePinSession | null>,
      allocateId: () => string,
      send: (request: NonNullable<SentenceEntry['pin']>['request']) => Promise<SentencePinReply | undefined>
    ) => {
      const occurredAt = deps.now()
      let pending: Promise<SentencePinReply | undefined> | undefined
      let attempt: NonNullable<SentenceEntry['pin']> | undefined
      await transact(tabId, (state, now, login) => {
        const card = findSentence(state.entries, id)
        const source = card?.source
        if (login?.binding !== binding || card?.sourceClaimOrder !== claim ||
            !source || source.tabId !== tabId || !hasCapturedSentenceDocument(source)) return { state }
        const capture = validatedSentenceSource(source, card.sentence)
        if (!capture || capture.owner !== login.owner) return { state }
        const previous = card.pin?.request.binding === binding ? card.pin : undefined
        if (previous?.reply?.ok ||
            (previous && !previous.reply && now < previous.startedAt + timeoutMs)) return { state }
        const request = {
          ...(previous?.request ?? {
            type: 'pinSentence' as const,
            source: { ...source, ...capture },
            sentence: card.sentence,
            binding,
            requestId: allocateId(),
          }),
          // A retained request can predate the dedicated action timestamp.
          occurredAt: previous?.request.occurredAt ?? previous?.startedAt ?? occurredAt,
        }
        attempt = { request, startedAt: now }
        return {
          state: { ...state, entries: patchSentence(state.entries, id, { pin: attempt }) },
          afterWrite: () => { pending = Promise.resolve().then(() => send(request)) },
        }
      }, session)
      if (!pending || !attempt) return
      const result = await pending.catch(() => undefined)
      const reply: SentencePinReply = result?.ok === false || (result?.ok && isServerPinId(result.pinId))
        ? result : { ok: false, code: 'write-failed' }
      const { request, startedAt } = attempt
      await transact(tabId, (state, _now, login) => {
        if (login?.binding !== binding) return { state }
        return {
          state: patchRetainedEntries(state, entries => {
            const card = entries.find((entry): entry is SentenceEntry =>
              entry.kind === 'sentence' && entry.sourceClaimOrder === claim
            )
            const pin = card?.pin
            if (!card || pin?.request.requestId !== request.requestId ||
                pin.startedAt !== startedAt) return entries
            return patchSentence(entries, card.id, { pin: { ...pin, reply } })
          }),
        }
      }, session)
    },

    claimSentenceEvent: (
      tabId: number,
      event: SentenceEventInput,
      languageQuery: LanguageQuery = assumeChinese
    ) =>
      transact(
        tabId,
        (state, now, language: ExplanationLanguage) =>
          fromDraft(claimSentence(state, event, language, now)),
        languageQuery
      ),

    claimPageWordEvent: (tabId: number, event: PageWordEventInput) =>
      transact(tabId, state => {
        if (state.claimedPageWordEventIds.includes(event.eventId)) {
          return { state }
        }
        const word = event.word.trim().toLowerCase()
        const key = wordCardKey(word)
        const claimed = {
          ...state,
          claimedPageWordEventIds: pushClaim(
            state.claimedPageWordEventIds,
            event.eventId
          ),
        }
        // A re-read only follows a word the panel already shows (ADR-138).
        const shown = state.entries.some(
          e => e.kind === 'word' && e.key === key
        )
        if (event.reread && !shown) return { state: claimed }
        const { loadCount, ...definition } = cardDefinition(event.ecp)
        const entries = upsertPageLookupCard(state.entries, {
          word,
          key,
          ...definition,
          // A re-read without a count leaves the card's count alone.
          ...((!event.reread || loadCount !== undefined) && { loadCount }),
          dictionaryStatus: 'loaded',
          contextStatus: 'none',
        })
        return {
          state: {
            ...claimed,
            entries:
              entries.length > state.entries.length
                ? trimToCap(entries)
                : entries,
            cleared: null,
          },
        }
      }),

    clear: (tabId: number) =>
      transact(tabId, (state, now) => {
        const generation = state.clearGeneration + 1
        return {
          state: {
            ...state,
            entries: [],
            cleared: {
              generation,
              entries: state.entries,
              expiresAt: now + PANEL_HISTORY_UNDO_MS,
            },
            clearGeneration: generation,
          },
        }
      }),

    undo: (tabId: number) =>
      transact(tabId, (state, now) =>
        state.cleared
          ? {
              state: {
                ...state,
                entries: state.cleared.entries.map(entry =>
                  entry.kind === 'sentence'
                    ? {
                        ...entry,
                        words: entry.words.map(word =>
                          word.contextFallbackPending
                            ? { ...word, startedAt: now }
                            : word
                        ),
                      }
                    : entry
                ),
                cleared: null,
              },
            }
          : { state }
      ),

    /** Drops the Undo stash only if it is generation `generation` and due. */
    discardClearedGeneration: (tabId: number, generation: number) =>
      transact(tabId, (state, now) =>
        state.cleared &&
        state.cleared.generation === generation &&
        state.cleared.expiresAt <= now
          ? { state: { ...state, cleared: null } }
          : { state }
      ),

    removeCard: (tabId: number, sentenceId: string | undefined, id: string) =>
      transact(tabId, state => ({
        state: {
          ...state,
          entries: removeCard(state.entries, sentenceId, id),
        },
      })),

    /** Writes a response back (the update applies the token rule itself). */
    patchEntries: (
      tabId: number,
      update: (entries: PanelEntry[]) => PanelEntry[]
    ) =>
      transact(tabId, state => ({
        state: patchRetainedEntries(state, update),
      })),

    /**
     * Writes a combined sentence-and-words response back in one transaction
     * (ADR-023 Decision 9), to the active entries and any unexpired Clear
     * snapshot. `plan` holds one individual request per still-current word
     * without a gloss; `deferred` those current only in the snapshot, which
     * the caller sends after Undo.
     */
    applySentenceWithWords: async (
      tabId: number,
      combined: CombinedPlan,
      response: CombinedResponse
    ): Promise<TransactionOutcome & { deferred: FallbackRequest[] }> => {
      let deferred: FallbackRequest[] = []
      const outcome = await transact(tabId, (state, now) => {
        const active = applyCombined(
          state.entries,
          combined,
          response,
          now,
          true
        )
        const snapshot = state.cleared
          ? applyCombined(state.cleared.entries, combined, response, now, false)
          : undefined
        const planned = new Set(active.fallbacks.map(f => f.token))
        deferred = (snapshot?.fallbacks ?? []).filter(
          f => !planned.has(f.token)
        )
        return {
          state: {
            ...state,
            entries: active.entries,
            cleared:
              state.cleared && snapshot
                ? { ...state.cleared, entries: snapshot.entries }
                : null,
          },
          plan: active.fallbacks,
        }
      })
      return { ...outcome, deferred: outcome.committed ? deferred : [] }
    },

    /** Start a fallback while the shared history still holds its visible token. */
    dispatchContextFallback: (
      tabId: number,
      request: FallbackRequest,
      send: () => void,
      defer: (state: StoredPanelHistory) => void
    ) => {
      const { sentenceId, key, token } = request
      const holds = (entries: PanelEntry[]) => {
        const card = findCardByToken(entries, sentenceId, key, token)
        return (
          card !== undefined &&
          card.contextStatus === 'loading' &&
          card.contextFallbackPending === true
        )
      }
      return transact(tabId, (state, now) => {
        if (!holds(state.entries)) {
          if (state.cleared && holds(state.cleared.entries)) defer(state)
          return { state }
        }
        return {
          state: {
            ...state,
            entries: patchCard(
              state.entries,
              sentenceId,
              key,
              { contextFallbackPending: undefined, startedAt: now },
              token
            ),
          },
          afterWrite: send,
        }
      })
    },

    /**
     * Retry of a sentence card (and the failed words nested in it, whose
     * failure the sentence's error row shares). No plan when the card is gone
     * or already loading.
     */
    retrySentence: (tabId: number, sentenceId: string) =>
      transact(tabId, (start, now) => {
        const entry = findSentence(start.entries, sentenceId)
        if (!entry || entry.status === 'loading') return { state: start }
        const alloc = allocateToken(start)
        let state: StoredPanelHistory = {
          ...alloc.state,
          entries: patchSentence(alloc.state.entries, sentenceId, {
            token: alloc.token,
            startedAt: now,
            status: 'loading',
            errorMessage: '',
            errorHttpStatus: undefined,
            sessionExpired: false,
            sessionUnverified: false,
          }),
        }
        // Failed absorbed words with a loaded dictionary share the one
        // combined request; other failed words follow their own rules.
        const absorbed = restartAbsorbed(
          state,
          entry.id,
          entry.words,
          now,
          sentenceCardLanguage(entry)
        )
        state = absorbed.state
        const explanationLanguage = sentenceCardLanguage(entry)
        const plan: PlannedRequest[] = [
          absorbed.words.length === 0
            ? {
                type: 'translateSentence',
                sentenceId: entry.id,
                sentence: entry.sentence,
                token: alloc.token,
                explanationLanguage,
              }
            : {
                type: 'translateSentenceWithWords',
                sentenceId: entry.id,
                sentence: entry.sentence,
                token: alloc.token,
                words: absorbed.words,
                explanationLanguage,
              },
        ]
        for (const card of entry.words) {
          if (
            isFailedCard(card) &&
            !isCardLoading(card) &&
            !isRetryableAbsorbed(card)
          ) {
            const retried = retryCard(
              state,
              entry.id,
              card,
              entry.sentence,
              now
            )
            state = retried.state
            plan.push(...retried.plan)
          }
        }
        return { state, plan }
      }),

    /** Retry of a word/phrase card's context half (or its whole chain). */
    retryContext: (tabId: number, sentenceId: string | undefined, id: string) =>
      transact(tabId, (state, now) => {
        const card = findCard(state.entries, sentenceId, id)
        const sentence = sentenceId
          ? findSentence(state.entries, sentenceId)?.sentence
          : card?.contextSentence
        if (!card || !sentence || isCardLoading(card)) return { state }
        return fromDraft(retryCard(state, sentenceId, card, sentence, now))
      }),

    /** Retry of the dictionary half alone (#686); a loading context half keeps its token. */
    retryDictionary: (
      tabId: number,
      sentenceId: string | undefined,
      id: string
    ) =>
      transact(tabId, (start, now) => {
        const card = findCard(start.entries, sentenceId, id)
        if (!card || card.dictionaryStatus === 'loading')
          return { state: start }
        const keepToken =
          card.contextStatus === 'loading' && card.token !== undefined
        const alloc = keepToken
          ? { state: start, token: card.token! }
          : allocateToken(start)
        return {
          state: {
            ...alloc.state,
            entries: patchCard(alloc.state.entries, sentenceId, id, {
              token: alloc.token,
              startedAt: keepToken ? (card.startedAt ?? now) : now,
              dictionaryStatus: 'loading',
              dictionaryError: undefined,
              dictionaryErrorHttpStatus: undefined,
              dictionaryErrorCode: undefined,
              dictionaryErrorUpgrade: undefined,
              dictionarySessionExpired: false,
              dictionarySessionUnverified: false,
            }),
          },
          plan: [
            {
              type: 'fetchDictionary',
              word: card.word,
              sentenceId,
              key: card.key,
              token: alloc.token,
              explanationLanguage: wordCardLanguage(card),
            },
          ],
        }
      }),

    /**
     * A phrase selected in a sentence (nested) or on the page (top-level).
     * An existing card moves up; one that failed is retried; one still
     * loading is left alone.
     */
    upsertPhrase: (
      tabId: number,
      phrase: string,
      sentence: string,
      sentenceId: string | undefined,
      languageQuery: LanguageQuery = assumeChinese
    ) =>
      transact(tabId, (start, now, assumed: ExplanationLanguage) => {
        const key =
          sentenceId === undefined
            ? topLevelPhraseCardKey(phrase, sentence)
            : wordCardKey(phrase)
        // A top-level phrase is one card per language (ADR-138).
        const id = sentenceId === undefined ? wordCardId(key, assumed) : key
        const existing = findCard(start.entries, sentenceId, id)
        if (existing) {
          const moved: StoredPanelHistory = {
            ...start,
            entries: reorderOrInsertCard(
              start.entries,
              sentenceId,
              id,
              () => existing
            ),
          }
          if (existing.contextStatus === 'error' && !isCardLoading(existing)) {
            return fromDraft(
              retryCard(moved, sentenceId, existing, sentence, now)
            )
          }
          return { state: moved }
        }
        const alloc = allocateToken(start)
        // A phrase nested in a sentence is explained in the sentence's
        // language; a top-level one in the assumed language (ADR-146).
        const owner = sentenceId
          ? findSentence(start.entries, sentenceId)
          : undefined
        const nestedLanguage = owner ? sentenceCardLanguage(owner) : undefined
        const entries = reorderOrInsertCard(
          alloc.state.entries,
          sentenceId,
          id,
          () => ({
            word: phrase,
            key,
            token: alloc.token,
            startedAt: now,
            explanationLanguage: nestedLanguage ?? assumed,
            dictionaryStatus: 'none',
            contextStatus: 'loading',
            contextSentence: sentenceId === undefined ? sentence : undefined,
          })
        )
        return {
          state: {
            ...alloc.state,
            // A nested card adds no top-level entry.
            entries: sentenceId === undefined ? trimToCap(entries) : entries,
          },
          plan: [
            {
              type: 'fetchContextTranslation',
              word: phrase,
              sentence,
              sentenceId,
              key,
              token: alloc.token,
              ...explanationLanguageField(nestedLanguage),
            },
          ],
        }
      }, languageQuery),

    /**
     * A word clicked inside the panel (ADR-017, ADR-103 Decision 4): `text` is
     * the whole clicked surface, `sourceId` the cardId of the word card it
     * belongs to, absent for the sentence card's own text. `language` is
     * captured by the caller before the transaction. An existing card is
     * reused without a request; `flash` is the cardId of one left above the
     * clicked card.
     */
    clickWord: async (
      tabId: number,
      rawWord: string,
      text: string,
      sentenceId: string | undefined,
      language: ExplanationLanguage = 'zh-Hans',
      sourceId?: string
    ): Promise<TransactionOutcome & { flash?: string }> => {
      let flash: string | undefined
      const outcome = await transact(
        tabId,
        (start, now) => {
          const word = rawWord.toLowerCase()
          const key = wordCardKey(word)
          const owner = sentenceId
            ? findSentence(start.entries, sentenceId)
            : undefined
          const id = wordCardId(key, language)
          const alloc = allocateToken(start)
          const { entries, placement, flash: flashAbove } = placeClickedCard(
            alloc.state.entries,
            sentenceId,
            sourceId,
            id,
            () => ({
              word,
              key,
              explanationLanguage: language,
              token: alloc.token,
              startedAt: now,
              dictionaryStatus: 'loading',
              contextStatus: 'loading',
              contextSentence: text === owner?.sentence ? undefined : text,
            })
          )
          if (flashAbove) flash = id
          if (placement === 'moved') return { state: { ...start, entries } }
          if (placement !== 'inserted') return { state: start }
          return {
            state: { ...alloc.state, entries },
            plan: [
              {
                type: 'fetchWordContext',
                word,
                sentence: text,
                sentenceId,
                key,
                token: alloc.token,
                counts: true,
                explanationLanguage: language,
              },
            ],
          }
        }
      )
      return { ...outcome, flash }
    },

    /**
     * The context half of a dictionary-then-context chain is about to be
     * sent: re-record its startedAt. False (do not send) when the card is
     * gone, timed out or carries another token.
     */
    markContextSent: async (
      tabId: number,
      sentenceId: string | undefined,
      key: string,
      token: number
    ): Promise<boolean> => {
      const outcome = await transact(tabId, (state, now) => {
        if (!findCardByToken(state.entries, sentenceId, key, token)) {
          return { state }
        }
        return {
          state: {
            ...state,
            entries: patchCard(
              state.entries,
              sentenceId,
              key,
              { startedAt: now },
              token
            ),
          },
        }
      })
      return (
        outcome.committed &&
        findCardByToken(outcome.state.entries, sentenceId, key, token) !==
          undefined
      )
    },

    async removeForTab(tabId: number): Promise<void> {
      await deps.requestLock(panelHistoryLockName(tabId), async () => {
        await deps.storage.remove(panelHistoryKey(tabId))
      })
    },
  }
}

export type PanelHistoryStore = ReturnType<typeof createPanelHistoryStore>

/** Chrome-backed deps for the Side Panel and background. */
export function chromePanelHistoryDeps(
  overrides: Partial<PanelHistoryStoreDeps> = {}
): PanelHistoryStoreDeps {
  return {
    storage: {
      get: async key => {
        const result = await chrome.storage.session.get(key)
        return result[key] as StoredPanelHistory | undefined
      },
      set: async (key, value) => {
        await chrome.storage.session.set({ [key]: value })
      },
      remove: async key => {
        await chrome.storage.session.remove(key)
      },
    },
    requestLock: (name, callback) => navigator.locks.request(name, callback),
    tabExists: async tabId => {
      try {
        await chrome.tabs.get(tabId)
        return true
      } catch {
        return false
      }
    },
    now: () => Date.now(),
    ...overrides,
  }
}
