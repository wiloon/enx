// Core data types for ENX extension

import type { ArticleChoiceReport } from '@/lib/articleChoiceShare'
import type { FeedbackSubmission } from '@/lib/feedback'
import type { LearningModeStatus } from '@/lib/learningModeStatus'
import type { SpanPair } from '@/lib/spanPairs'

export type Sense = {
  pos: string
  gloss: string
  example?: string
}

export interface WordData {
  // The words row id; absent on a miss, and on an AI definition that was not
  // stored. Recording a lookup needs it (ADR-059 Decision 3).
  Id?: string
  Key: string
  English: string
  Pronunciation: string
  Chinese: string
  // Unknown until the cache-hit POST answers (ADR-061).
  LoadCount?: number
  Known?: boolean
  WordType: number
  // Where the definition first came from; absent on a miss (ADR-045). "ai"
  // marks a definition a model wrote rather than the dictionary.
  Origin?: 'ecdict' | 'ai' | 'wiktionary'
  // The language this definition was answered in (ADR-133). Absent from an
  // older server; the client then treats the answer as zh-Hans.
  ExplanationLanguage?: 'zh-Hans' | 'en'
  // English-English fields (ADR-133); empty / absent in zh-Hans answers.
  Senses?: Sense[]
  LemmaNote?: string
  PronunciationUS?: string
  PronunciationUK?: string
  // Present only on a lookup that found nothing, when the server has the AI
  // word fallback set up: CanUse = this user may use it (offer a button; if
  // not, point at billing), Auto = it should also start by itself.
  AIFallback?: { CanUse: boolean; Auto: boolean }
}

export interface User {
  id: number
  username: string
  email?: string
  status?: string
  isLoggedIn: boolean
}

export interface AuthResponse {
  user: User
  sessionId?: string
  session_id?: string // API actually returns this field name
  status?: string
  token?: string
}

export interface ApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
  message?: string
}

export type ApiRequestResult = {
  success: boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: any
  error?: string
  sessionExpired?: boolean
  // The forced replay carried a freshly minted token and still got a 401
  // (#686): the account session is left alone.
  sessionUnverified?: boolean
  // With sessionUnverified: the account generation the request ran under,
  // so the side panel can tell at delivery whether the account has changed.
  accountGeneration?: number
  // HTTP status of a failed response (undefined for network-level failures
  // that never got a response at all). Lets callers distinguish billing
  // errors -- 402 insufficient AI credit, 429 daily dictionary quota
  // exceeded -- from a generic failure, so the UI can point the user at
  // /billing instead of just showing "translation failed" (TASK-SPEC
  // §4.1/§4.2, Phase 4).
  status?: number
  // The failed response's own `code`, when enx-api gave one. The 429s are
  // told apart by it, not by status (ADR-060 Decision 4): too_many_requests
  // (request rate limit), lookup_quota_exceeded, trial_limit_day/_minute,
  // rate_limited (AI lookups).
  code?: string
  // The failed response said `upgrade: true`: a free user's quota refusal
  // (lib/rateLimit.ts).
  upgrade?: true
  // Retry-After, in milliseconds, when the response carried one.
  retryAfterMs?: number
  // fetch itself failed, so there was no response at all.
  networkError?: boolean
  // A scoped request lost its initiating account or session.
  fenced?: true
}

export interface WordResponse {
  ecp: WordData
}

export interface PopupPosition {
  x: number
  y: number
}

export interface ContentMessage {
  type:
    | 'getOneWord'
    | 'prefetchDefinitions'
    | 'getReviewWords'
    | 'markKnown'
    | 'recordWordLookup'
    | 'enxRun'
    | 'login'
    | 'logout'
    | 'openSentencePanel'
    | 'translateSentence'
    | 'translateWordInContext'
    | 'translateSentenceWithWords'
    | 'recordPageWordLookup'
    | 'reportReadingProgress'
    | 'submitPageReport'
    | 'submitFeedback'
    | 'submitArticleChoice'
    | 'savePage'
    | 'removeSavedPage'
    | 'shouldAutoEnable'
    | 'learningModeStatus'
    | 'pinHintDismissed'
    | 'learningAccess'
    | 'getAnonymousEntry'
    | 'getExplanationLanguage'
  word?: string
  // Set on 'recordWordLookup': the words row id the lookup answered with.
  wordId?: string
  // A stale cached id was refused: invalidate it and fetch again.
  refresh?: boolean
  // Set on 'getOneWord' and 'defineWordWithAI' while the page has a visit
  // language (ADR-129): the request-level explanationLanguage, which never
  // becomes the worker's assumed language.
  explanationLanguage?: 'zh-Hans' | 'en'
  // Set on 'prefetchDefinitions': the page's highlighted words, by wordKey.
  words?: string[]
  userId?: number
  username?: string
  password?: string
  data?: unknown
  sentence?: string
  source?: SentenceSource
  // Set on 'openSentencePanel' by the phrase-in-context lookup (ADR-008): a
  // non-empty phrase means "show a phrase card for this text within
  // `sentence`", not the whole-sentence translation slot. Left unset by the
  // other two 'openSentencePanel' callers (single-word "🔤 整句翻译" button,
  // ADR-007 drag-select-sentence translation).
  phrase?: string
  // Set on 'openSentencePanel': the page's wordCache entries for the
  // sentence's words, passed through to PendingSentenceContext (ADR-053).
  wordStates?: Record<string, WordData>
  // Set on 'recordPageWordLookup': the already-fetched dictionary result to
  // mirror into the Side Panel (ADR-006). A mirrored card shows this lookup;
  // it never records it a second time.
  ecp?: WordData
  // Set on 'recordPageWordLookup' when `ecp` is the popover's re-read after
  // an explanation-language switch: no lookup was counted (ADR-138).
  reread?: boolean
  // Set on 'translateWordInContext': that word's dictionary definition,
  // looked up by the caller BEFORE sending this message (dictionary-first),
  // so the model can explain a divergence instead of guessing blind. Empty
  // when the word has no dictionary entry or the lookup failed.
  dictionaryDefinition?: string
  // Set on 'translateWordInContext' with the card's capped, filtered sense
  // list (ADR-103 Decision 2), and the unnumbered note that goes with it.
  dictionarySenses?: string[]
  lemmaNote?: string
  // Set on 'translateSentenceWithWords' (ADR-023 Decision 9): the word cards a
  // sentence absorbed, each with its dictionary meaning ('' when none).
  sentenceWords?: SentenceWordRequest[]
  // Set on 'reportReadingProgress' (ADR-028): one reading session's increment
  // to today's counters. Always a delta, never an absolute -- the content
  // script owns the watermark and reports only what it has not reported yet.
  delta?: ReadingStatsDelta
  // Set on 'submitPageReport' (ADR-010 Decision 8): a page the user confirmed
  // they want reported. `url` is already sanitized by the popup; enx-api
  // sanitizes again and does not trust it.
  pageReport?: { url: string; reason: string; adapter: string }
  // Set on 'submitFeedback' (ADR-076): the user's written feedback. `url` is
  // the cleaned URL as the user left it, possibly ''.
  feedback?: FeedbackSubmission
  // Set on 'submitArticleChoice' (ADR-073): a confirmed choice the user agreed
  // to share. `url` is already cleaned; enx-api sanitizes it again.
  articleChoice?: ArticleChoiceReport
  // Set on 'savePage' (ADR-032): the page the user chose to save (收藏).
  // The URL is sent as the browser has it; enx-api normalizes it (drops the
  // fragment, credentials and tracking parameters) and returns what it stored.
  savedPage?: { url: string; title: string }
  // Set on 'removeSavedPage' (ADR-032 Decision 4a): enx-api's id for the
  // saved page. Only the id is sent, never the tab's address.
  savedPageId?: string
  // Set on 'learningModeStatus' (adr-046): what the toolbar badge should show
  // for the sending tab.
  status?: LearningModeStatus
}

// The L0 half of ADR-028's metric set. The other columns of `daily_stats`
// either come from the server (word_lookups, on the metered lookup seam) or
// are v1.1 and still zero everywhere.
export interface ReadingStatsDelta {
  wordsRead?: number
  articlesRead?: number
}

export interface SentenceWordRequest {
  word: string
  dictionaryDefinition: string
  dictionarySenses?: string[]
  lemmaNote?: string
}

export interface SentenceWordGloss {
  word: string
  chinese: string
  why: string
  // 1-based pick from the word's sent list (ADR-103 Decision 2).
  sense?: number
  // A simpler English synonym for the word in this sentence (ADR-103
  // Decision 3); absent in zh-Hans and when the model gave none.
  synonym?: string
}

export interface BackgroundResponse {
  success: boolean
  queryCount?: number
  known?: boolean
  // From POST /api/me/word-lookups (ADR-140): updates the assumed language.
  // From the translate endpoints: the language the answer is in (ADR-103).
  explanationLanguage?: string
  data?: unknown
  // Set by 'shouldAutoEnable' (adr-039): this page's site is one the user
  // chose "Always enable on this site" for, and they are signed in.
  autoEnable?: boolean
  // Set by 'learningModeStatus' (adr-046 Decision 6): the toolbar icon is not
  // pinned and the "pin Catglish" hint has shows left.
  showPinHint?: boolean
  error?: string
  ecp?: WordData
  // Set by 'getReviewWords' (ADR-069): enx-api's [english, queryCount]
  // pairs, as received; lib/reviewList.ts checks their shape.
  reviewWords?: unknown
  sessionExpired?: boolean
  // enx-api refused a freshly minted token while Clerk still holds the
  // session (#686). Only the surface that asked shows it; never set together
  // with sessionExpired.
  sessionUnverified?: boolean
  // With sessionUnverified: the worker's account generation the request ran
  // under, checked by the side panel at delivery (lib/panelAccountFence.ts).
  accountGeneration?: number
  // Set by the content script's own sender, never by the background: this
  // tab's script was cut off by an extension reload or update and the page
  // has to be reloaded (lib/extensionContext.ts).
  extensionUpdated?: boolean
  // HTTP status of a failed request, when there was one -- 402 (insufficient
  // AI credit) and 429 (daily dictionary quota exceeded) get distinct UI
  // treatment in SidePanel.tsx instead of a generic error message.
  status?: number
  // The failed response's `code`: which 429 it is (lib/rateLimit.ts,
  // ADR-060 Decision 4).
  code?: string
  // The failed response said `upgrade: true`: a free user's quota refusal.
  upgrade?: boolean
  // How long the server asked us to wait before retrying (Retry-After).
  retryAfterMs?: number
  // Set by the 'openSentencePanel' handler: true when the Side Panel is
  // showing the pending sentence -- either chrome.sidePanel.open() succeeded,
  // or the tab's own panel was already open (detected via
  // chrome.runtime.getContexts) and picks up the new context through its
  // storage.onChanged listener. False means the caller should fall back to
  // the "click the toolbar icon" hint (the click's user gesture didn't
  // survive being forwarded through runtime.sendMessage -- see
  // TASK-SPEC-enx-chrome-sentence-translation-sidepanel.md §3.2 trigger path③).
  panelOpened?: boolean
  // Set by the 'translateSentence' handler on success.
  chinese?: string
  // Set by both sentence handlers when the reply carries span pairs (ADR-103
  // Decision 5): the account has `sentenceSpanPairs` on.
  pairs?: SpanPair[]
  // Set by the 'translateSentenceWithWords' handler on success: one gloss per
  // requested word, in request order. An empty `chinese` means the model gave
  // none and that word needs an individual translateWordInContext call.
  words?: SentenceWordGloss[]
  // Set by the 'translateWordInContext' handler: one short clause
  // explaining why the contextual meaning differs from the word's
  // dictionary definition passed in the request. Empty when no dictionary
  // definition was given, or the model judged the contextual meaning
  // unsurprising.
  why?: string
  // Set by the 'translateWordInContext' handler: the model's 1-based pick
  // from the sent dictionarySenses, when it directly matches the sentence.
  sense?: number
  // Set by the 'translateWordInContext' handler: the simpler English synonym.
  synonym?: string
}

/** A sentence in a page's article and what it takes to find it again. */
export interface ReadingAnchor {
  /** Whitespace-normalized; the only part a user ever sees. */
  sentence: string
  /** Up to ANCHOR_CONTEXT_CHARS of article text on either side. */
  before: string
  after: string
  /** Where the sentence starts in the article text, and that text's length. */
  offset: number
  articleLength: number
  /** Normalized with savedPageKey (ADR-032). */
  sourceUrl: string
  title: string
  /** When the lookup or translation happened, epoch ms. */
  occurredAt: number
}

export interface SentenceSource {
  owner?: string
  bookKey: string
  anchor: ReadingAnchor
  readerExcerpt?: TomeshelfExcerptSource
}

type TomeshelfPoint = { block: number; offset: number }
export interface TomeshelfExcerptSource {
  captureId: string
  binding: string
  bookId: string
  document: number
  render: number
  range: { start: TomeshelfPoint; end: TomeshelfPoint }
}

export type TomeshelfExcerptResult = 'saved' | 'retry' | 'failed' | null

// What a tab's Side Panel should show, stored in chrome.storage.session under
// pendingSentenceKey(tabId) (src/lib/sidePanel.ts, ADR-050).
export interface PendingSentenceContext {
  source?: SentenceSource & {
    tabId: number
    frameId: number
    documentId: string
  }
  sentence: string
  word: string
  // Non-empty when this context is a phrase-in-context lookup (ADR-008):
  // SidePanel.tsx renders a phrase card for `phrase` within `sentence`
  // instead of running the whole-sentence translation slot. Not reused from
  // `word` deliberately -- `word` is already non-empty for the unrelated
  // single-word "🔤 整句翻译" button flow, and branching SidePanel.tsx on it
  // would change that existing flow's behavior too.
  phrase?: string
  // The word popover's explanation language for this sentence (ADR-146
  // Decision 3); absent means the assumed preference.
  explanationLanguage?: 'zh-Hans' | 'en'
  createdAt: number
  // Identity of this page event (ADR-090 Decision 4). Panels claim by
  // eventId; createdAt is display/order only and may collide.
  eventId: string
  // The page's wordCache entries for the words in `sentence`, keyed by
  // lower-cased word, so the panel can underline the sentence original the
  // way the page does (ADR-053). Absent when the page had none to give.
  wordStates?: Record<string, WordData>
}

// Side Panel -> content script (ADR-053 Decision 4): a single word was
// looked up in the panel, so the page should record its new review stage
// in wordCache and repaint its underlines.
export interface PanelWordLookupMessage {
  action: 'panelWordLookup'
  word: string
  ecp: WordData
}

// The most recent word looked up via the page's word popover, stored under
// latestPageWordKey(tabId) (src/lib/sidePanel.ts, ADR-050). Overwritten on
// every lookup (no history kept) -- see
// docs/architecture/adr-006-page-word-lookup-in-sidepanel.md. Unlike the
// pending sentence, writing it never triggers sentence translation and never
// forces the Side Panel open.
export interface LatestPageWordLookup {
  // The popover re-read after an explanation-language switch (ADR-138).
  reread?: boolean
  word: string
  ecp: WordData
  createdAt: number
  // Identity of this page event (ADR-090 Decision 4).
  eventId: string
}
