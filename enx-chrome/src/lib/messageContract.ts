// The messages the extension's parts send each other, one entry per message:
// what goes on the wire and what comes back (#1268).
//
// The wire format is fixed. A content script outlives an extension update
// (lib/extensionContext.ts), so a page may still send or expect the old shape:
// never rename a message or change the key it is sent under. Some messages
// are keyed on `type` and some on `action`; the background reads either
// (`request.type || request.action`), the content script reads `action` only.
//
// Types only: this module imports no chrome.* and has no code besides the two
// name lists, which exist so a test can compare them with the listeners.

import type { AuthSessionView, AuthorizationOutcome } from '@/lib/auth/types'
import type { DiscoveredFrame } from '@/lib/documentDiscovery'
import type { AnonymousLookup } from '@/lib/anonymousLookup'
import type { ExplanationLanguage } from '@/lib/assumedExplanationLanguage'
import type { ArticleChoiceReport } from '@/lib/articleChoiceShare'
import type { FeedbackSubmission, PageFeedbackContext } from '@/lib/feedback'
import type { EnableOutcome } from '@/lib/enableOutcome'
import type { LearningAccess } from '@/lib/learningAccess'
import type { LearningModeStatus } from '@/lib/learningModeStatus'
import type {
  ActivationEvidence,
  ActivationMessage,
  ActivationReply,
  ApiRequestResult,
  EnxRunMetadata,
  PageActionResponse,
  PreferenceChanges,
  PreferencesResult,
  SelectedStartup,
  TargetLossEvidence,
} from '@/lib/messageTypes'
import type { PageReportPayload } from '@/lib/pageReport'
import type {
  AccountInvalidatedMessage,
  PanelAccountFreshness,
} from '@/lib/panelAccountFence'
import type { PopupSummary } from '@/lib/popupSummary'
import type { PronunciationRecordingReply } from '@/lib/pronunciationRecording'
import type { WriteResult } from '@/lib/readingPositionWriter'
import type { ResumeOpenResult } from '@/lib/readingPositionResume'
import type { SessionLossCause } from '@/lib/signedOut'
import type {
  BackgroundResponse,
  ReadingAnchor,
  ReadingStatsDelta,
  PendingSentenceContext,
  SentenceSource,
  TomeshelfExcerptSource,
  TomeshelfExcerptResult,
  SentenceWordRequest,
  WordData,
} from '@/types'

import type { StoredThemePreference } from '@/lib/themeRecord'

export type ThemeWriteReply =
  { success: true; record: StoredThemePreference } | { success: false }

type NoPayload = Record<never, never>

// A message keyed on `type`, and one keyed on `action`.
type ByType<Name extends string, Payload = NoPayload> = { type: Name } & Payload
type ByAction<Name extends string, Payload = NoPayload> = {
  action: Name
} & Payload

interface Exchange<Request, Response> {
  request: Request
  response: Response
}

type Acknowledged = { success: boolean }

// --- To the background worker (chrome.runtime.sendMessage) -----------------
//
// One entry per `case` of the onMessage switch in background.ts. Where the
// handler builds its answer from an API result the response is the shared
// `BackgroundResponse` bag, as the callers read it today.

export interface BackgroundExchanges {
  learningModeActivation: Exchange<ActivationMessage, ActivationReply>
  refreshPopupPolicy: Exchange<ByType<'refreshPopupPolicy'>, number>
  refreshThemePolicy: Exchange<ByType<'refreshThemePolicy'>, number>
  setThemePreference: Exchange<
    ByType<'setThemePreference', { record: StoredThemePreference }>,
    ThemeWriteReply
  >
  getOneWord: Exchange<
    ByType<
      'getOneWord',
      {
        word: string
        refresh?: boolean
        explanationLanguage?: ExplanationLanguage
      }
    >,
    BackgroundResponse
  >
  learningAccess: Exchange<
    ByType<'learningAccess'>,
    { access: LearningAccess; subject?: string; positionSession?: string }
  >
  getAnonymousEntry: Exchange<
    ByType<
      'getAnonymousEntry',
      { word: string; explanationLanguage?: ExplanationLanguage }
    >,
    AnonymousLookup
  >
  getPronunciationRecording: Exchange<
    ByType<
      'getPronunciationRecording',
      { word: string; requestId: string; tabId?: number }
    >,
    PronunciationRecordingReply
  >
  cancelPronunciation: Exchange<
    ByType<'cancelPronunciation', { requestId?: string; tabId?: number }>,
    Acknowledged
  >
  prefetchDefinitions: Exchange<
    ByType<'prefetchDefinitions', { words: string[] }>,
    BackgroundResponse
  >
  panelAccountFreshness: Exchange<
    ByType<'panelAccountFreshness'>,
    PanelAccountFreshness
  >
  openOptionsPage: Exchange<ByType<'openOptionsPage'>, BackgroundResponse>
  accountSignedOut: Exchange<ByType<'accountSignedOut'>, BackgroundResponse>
  getReviewWords: Exchange<ByType<'getReviewWords'>, BackgroundResponse>
  GET_POPUP_SUMMARY: Exchange<ByType<'GET_POPUP_SUMMARY'>, PopupSummary>
  markKnown: Exchange<
    ByType<'markKnown', { word: string; userId?: number }>,
    BackgroundResponse
  >
  recordWordLookup: Exchange<
    ByType<'recordWordLookup', { wordId: string }>,
    BackgroundResponse
  >
  locateSentence: Exchange<
    ByType<
      'locateSentence',
      {
        source: NonNullable<PendingSentenceContext['source']>
        sentence: string
      }
    >,
    Acknowledged
  >
  openSentencePanel: Exchange<
    ByType<
      'openSentencePanel',
      {
        word: string
        sentence: string
        phrase?: string
        source?: SentenceSource
        wordStates?: Record<string, WordData>
        explanationLanguage?: ExplanationLanguage
      }
    >,
    BackgroundResponse
  >
  getSentencePinSession: Exchange<ByType<'getSentencePinSession'>, SentencePinSession | null>
  listSentencePinIds: Exchange<ByType<'listSentencePinIds', { binding: string }>, string[] | null>
  pinSentence: Exchange<
    ByType<
      'pinSentence',
      {
        source: NonNullable<PendingSentenceContext['source']>
        sentence: string
        requestId: string
        binding: string
        occurredAt?: number
      }
    >,
    SentencePinReply
  >
  pinnedExcerptResult: Exchange<
    ByType<'pinnedExcerptResult', {
      tabId: number
      frameId: number
      documentId: string
      binding: string
      key: string
      retry: boolean
    }>,
    TomeshelfExcerptResult
  >
  pinnedExcerptInvalidated: Exchange<
    ByType<'pinnedExcerptInvalidated', { captureId: string }>,
    Acknowledged
  >
  recordPageWordLookup: Exchange<
    ByType<
      'recordPageWordLookup',
      { word: string; ecp?: WordData; reread?: boolean }
    >,
    BackgroundResponse
  >
  getExplanationLanguage: Exchange<
    ByType<'getExplanationLanguage'>,
    BackgroundResponse
  >
  recordReadingPosition: Exchange<
    ByType<'recordReadingPosition', {
      bookKey: string
      anchor: ReadingAnchor
      owner: string
      positionSession: string
    }>,
    WriteResult
  >
  openReadingPosition: Exchange<
    ByType<'openReadingPosition', { bookKey: string; owner: string }>,
    ResumeOpenResult
  >
  resumeReadingPosition: Exchange<
    ByType<'resumeReadingPosition', { offer: string }>,
    { ok: boolean; code?: 'disabled' }
  >
  clearReadingPositionHandoff: Exchange<
    ByType<'clearReadingPositionHandoff'>,
    { ok: boolean; code?: 'disabled' }
  >
  flushReadingPositions: Exchange<
    ByType<'flushReadingPositions', { positionSession: string }>,
    WriteResult
  >
  reportReadingProgress: Exchange<
    ByType<'reportReadingProgress', { delta: ReadingStatsDelta }>,
    BackgroundResponse
  >
  submitPageReport: Exchange<
    ByType<'submitPageReport', { pageReport: PageReportPayload }>,
    BackgroundResponse
  >
  submitFeedback: Exchange<
    ByType<'submitFeedback', { feedback: FeedbackSubmission }>,
    BackgroundResponse
  >
  submitArticleChoice: Exchange<
    ByType<'submitArticleChoice', { articleChoice: ArticleChoiceReport }>,
    BackgroundResponse
  >
  savePage: Exchange<
    ByType<'savePage', { savedPage: { url: string; title: string } }>,
    ApiRequestResult
  >
  removeSavedPage: Exchange<
    ByType<'removeSavedPage', { savedPageId: string }>,
    ApiRequestResult
  >
  translateSentence: Exchange<
    ByType<
      'translateSentence',
      { sentence: string; explanationLanguage?: ExplanationLanguage }
    >,
    BackgroundResponse
  >
  translateWordInContext: Exchange<
    ByType<
      'translateWordInContext',
      {
        sentence: string
        word: string
        dictionaryDefinition: string
        dictionarySenses?: string[]
        lemmaNote?: string
        explanationLanguage?: ExplanationLanguage
      }
    >,
    BackgroundResponse
  >
  translateSentenceWithWords: Exchange<
    ByType<
      'translateSentenceWithWords',
      {
        sentence: string
        sentenceWords: SentenceWordRequest[]
        explanationLanguage?: ExplanationLanguage
      }
    >,
    BackgroundResponse
  >
  defineWordWithAI: Exchange<
    ByType<
      'defineWordWithAI',
      { word: string; explanationLanguage?: ExplanationLanguage }
    >,
    BackgroundResponse
  >
  getPreferences: Exchange<ByType<'getPreferences', { fresh?: boolean }>, BackgroundResponse>
  updatePreferences: Exchange<
    ByType<'updatePreferences', { changes: PreferenceChanges }>,
    BackgroundResponse
  >
  openWebSignIn: Exchange<ByAction<'openWebSignIn'>, AuthorizationOutcome>
  getAuthSession: Exchange<ByAction<'getAuthSession'>, AuthSessionView>
  signOut: Exchange<ByAction<'signOut'>, AuthorizationOutcome>
  shouldAutoEnable: Exchange<ByType<'shouldAutoEnable'>, BackgroundResponse>
  learningModeStatus: Exchange<
    ByType<'learningModeStatus', { status: LearningModeStatus; targetLoss?: TargetLossEvidence }>,
    BackgroundResponse
  >
  pinHintDismissed: Exchange<ByType<'pinHintDismissed'>, BackgroundResponse>
  // ADR-117: a content-script error envelope for the worker to post to Sentry.
  SENTRY_ENVELOPE: Exchange<
    ByType<'SENTRY_ENVELOPE', { envelope: unknown }>,
    BackgroundResponse
  >

  // ADR-154: stateless exact-document operations. The sender's tab and
  // top document are the only trusted identity; a child id is a target.
  probeDocumentDiscovery: Exchange<
    ByType<
      'probeDocumentDiscovery',
      { generation: number; originatingDocumentId?: string }
    >,
    ProbeDocumentResponse
  >
  injectExactDocument: Exchange<
    ByType<
      'injectExactDocument',
      {
        generation: number
        documentId: string
        originatingDocumentId?: string
      }
    >,
    InjectDocumentResponse
  >
  relayExactDocument: Exchange<
    ByType<
      'relayExactDocument',
      {
        generation: number
        documentId: string
        message: Record<string, unknown>
        originatingDocumentId?: string
      }
    >,
    RelayDocumentResponse
  >
  authorizeSelectedChild: Exchange<
    ByType<'authorizeSelectedChild', { startup: SelectedStartup; processing?: boolean }>,
    { allowed: boolean }
  >

  // No sender in src/: typed by hand in DevTools when debugging.
  validateSession: Exchange<ByType<'validateSession'>, ApiRequestResult>
  debugStorage: Exchange<
    ByType<'debugStorage'>,
    { success: boolean; storage: Record<string, unknown>; signedIn: boolean }
  >
  getSwLog: Exchange<ByType<'getSwLog'>, { success: boolean; log: unknown }>
  hello: Exchange<ByType<'hello'>, { success: boolean; message: string }>
}

export type ExactDocumentOperation = 'probe' | 'inject' | 'relay'

export type ExactDocumentReason =
  | 'invalid-sender'
  | 'conflicting-origin'
  | 'invalid-request'
  | 'probe-rejected'
  | 'injection-failed'
  | 'relay-failed'

// Each operation has its own success and failure. Invalid-sender keeps a
// finite generation and a supplied child id, and originatingDocumentId is
// `never` there: the request's id is untrusted. Every other answer carries
// the sender's document. Generation and the child id are present when the
// handler had them; browser failures always have both.
interface DocumentBinding {
  originatingDocumentId: string
  generation: number
}

export interface ProbeDocumentSuccess extends DocumentBinding {
  ok: true
  operation: 'probe'
  frames: DiscoveredFrame[]
}

export interface InjectDocumentSuccess extends DocumentBinding {
  ok: true
  operation: 'inject'
  targetDocumentId: string
}

export interface RelayDocumentSuccess extends DocumentBinding {
  ok: true
  operation: 'relay'
  targetDocumentId: string
  reply: unknown
}

interface InvalidSenderReply<Op extends ExactDocumentOperation> {
  ok: false
  operation: Op
  reason: 'invalid-sender'
  originatingDocumentId?: never
  generation?: number
  targetDocumentId?: string
}

interface OpenFailure<
  Op extends ExactDocumentOperation,
  Reason extends string,
> {
  ok: false
  operation: Op
  reason: Reason
  originatingDocumentId: string
  generation?: number
  targetDocumentId?: string
}

export type ProbeDocumentFailure =
  | InvalidSenderReply<'probe'>
  | OpenFailure<'probe', 'conflicting-origin' | 'invalid-request'>
  | (DocumentBinding & {
      ok: false
      operation: 'probe'
      reason: 'probe-rejected'
      targetDocumentId?: string
    })

export type InjectDocumentFailure =
  | InvalidSenderReply<'inject'>
  | OpenFailure<'inject', 'conflicting-origin' | 'invalid-request'>
  | (DocumentBinding & {
      ok: false
      operation: 'inject'
      reason: 'injection-failed'
      targetDocumentId: string
    })

export type RelayDocumentFailure =
  | InvalidSenderReply<'relay'>
  | OpenFailure<'relay', 'conflicting-origin' | 'invalid-request'>
  | (DocumentBinding & {
      ok: false
      operation: 'relay'
      reason: 'relay-failed' | 'no-receiver'
      targetDocumentId: string
    })

export type ProbeDocumentResponse = ProbeDocumentSuccess | ProbeDocumentFailure
export type InjectDocumentResponse =
  InjectDocumentSuccess | InjectDocumentFailure
export type RelayDocumentResponse = RelayDocumentSuccess | RelayDocumentFailure

export type ExactDocumentResponse =
  ProbeDocumentResponse | InjectDocumentResponse | RelayDocumentResponse

type _Assignable<A, B> = [A] extends [B] ? true : false
type _Assert<T extends true> = T
type _Reject<A, B> = _Assignable<A, B> extends true ? false : true
type _BadInjectSuccess = {
  ok: true
  operation: 'inject'
  originatingDocumentId: string
  generation: number
}
type _BadProbeSuccess = {
  ok: true
  operation: 'probe'
  originatingDocumentId: string
  generation: number
}
type _BadRelaySuccess = {
  ok: true
  operation: 'relay'
  originatingDocumentId: string
  generation: number
  targetDocumentId: string
}
type _MismatchedReason = {
  ok: false
  operation: 'probe'
  reason: 'injection-failed'
  originatingDocumentId: string
  generation: number
}
type _InvalidSenderOrigin = {
  ok: false
  operation: 'inject'
  reason: 'invalid-sender'
  originatingDocumentId: string
  generation: number
}
export type ExactDocumentContractChecks = [
  _Assert<_Reject<_BadInjectSuccess, ExactDocumentResponse>>,
  _Assert<_Reject<_BadProbeSuccess, ExactDocumentResponse>>,
  _Assert<_Reject<_BadRelaySuccess, ExactDocumentResponse>>,
  _Assert<_Reject<_MismatchedReason, ExactDocumentResponse>>,
  _Assert<_Reject<_InvalidSenderOrigin, ExactDocumentResponse>>,
]

export type BackgroundMessageName = keyof BackgroundExchanges
export type BackgroundRequest =
  BackgroundExchanges[BackgroundMessageName]['request']

// --- To a tab's content script (chrome.tabs.sendMessage) -------------------
//
// One entry per `case` of the onMessage switch in content.tsx. The response
// is what a current content script answers. A script left over from an older
// version may not know the action, and a frame may not answer at all, so
// callers keep their own guards.

export interface ContentExchanges {
  getReadingDocument: Exchange<ByAction<'getReadingDocument'>, ReadingDocument | null>
  locateSentence: Exchange<
    ByAction<'locateSentence', { source: SentenceSource }>,
    Acknowledged
  >
  beginPinnedExcerpt: Exchange<
    ByAction<'beginPinnedExcerpt', { source: TomeshelfExcerptSource; key: string }>,
    boolean
  >
  pinnedExcerptResult: Exchange<
    ByAction<'pinnedExcerptResult', { key: string; binding: string; retry: boolean }>,
    TomeshelfExcerptResult
  >
  dismissPagePopover: Exchange<ByAction<'dismissPagePopover'>, Acknowledged>
  stopPronunciation: Exchange<
    ByAction<'stopPronunciation', { tabId?: number; requestId?: string }>,
    Acknowledged
  >
  panelWordLookup: Exchange<
    ByAction<'panelWordLookup', { word: string; ecp: WordData }>,
    Acknowledged
  >
  captureGrantActivation: Exchange<
    ByAction<'captureGrantActivation'>,
    { generation: number | null }
  >
  activateLearningMode: Exchange<
    ByAction<'activateLearningMode', {
      approval: ActivationEvidence
      activationId?: string
      selectedTopDocumentId?: string
    }>,
    PageActionResponse
  >
  validateSelectedChild: Exchange<
    ByAction<'validateSelectedChild', {
      startup: SelectedStartup
      documentId: string
      frameId: number
      processing?: boolean
    }>,
    { allowed: boolean }
  >
  startSelectedChild: Exchange<
    ByAction<'startSelectedChild', { startup: SelectedStartup; requireSignedIn?: boolean }>,
    EnableOutcome & { access?: LearningAccess }
  >
  cancelSelectedChild: Exchange<
    ByAction<'cancelSelectedChild', { startup: SelectedStartup; keepPopover?: boolean }>,
    Acknowledged
  >
  cancelSelectedStartup: Exchange<
    ByAction<'cancelSelectedStartup', { activationId: string }>,
    Acknowledged
  >
  enxRun: Exchange<
    ByAction<'enxRun', { grantGeneration?: number }>,
    PageActionResponse
  >
  validateEnxRun: Exchange<
    ByAction<'validateEnxRun',
      | { attemptId: string; activationId?: string }
      | { activationId: string; attemptId?: string }
    >,
    Pick<EnxRunMetadata, 'currentness'>
  >
  enxStop: Exchange<
    ByAction<'enxStop'> & { approval?: ActivationEvidence },
    Acknowledged & { evidence?: ActivationEvidence }
  >
  autoEnableOnSignInReturn: Exchange<
    ByAction<'autoEnableOnSignInReturn'>,
    Acknowledged
  >
  getLearningModeStatus: Exchange<
    ByAction<'getLearningModeStatus'>,
    { status: LearningModeStatus; targetLoss?: TargetLossEvidence }
  >
  chooseArticle: Exchange<ByAction<'chooseArticle'>, PageActionResponse>
  useAutomaticArticle: Exchange<
    ByAction<'useAutomaticArticle'>,
    PageActionResponse
  >
  getArticleChoice: Exchange<ByAction<'getArticleChoice'>, PageActionResponse>
  getFeedbackContext: Exchange<
    ByAction<'getFeedbackContext'>,
    PageFeedbackContext
  >
  getPageInfo: Exchange<
    ByAction<'getPageInfo'>,
    { title: string; url: string; isEnxEnabled: boolean }
  >
  // ADR-147: the side panel reads and sets the tab's current explanation
  // language, which only the content script holds.
  refreshExplanationLanguagePreferences: Exchange<
    ByAction<'refreshExplanationLanguagePreferences', { startup?: SelectedStartup }>,
    PreferencesResult | undefined
  >
  getCurrentExplanationLanguage: Exchange<
    ByAction<'getCurrentExplanationLanguage', { startup?: SelectedStartup }>,
    | {
        explanationLanguage?: ExplanationLanguage
        switchEnabled?: boolean
        documentId?: string
      }
    | undefined
  >
  setCurrentExplanationLanguage: Exchange<
    ByAction<
      'setCurrentExplanationLanguage',
      { explanationLanguage: ExplanationLanguage; startup?: SelectedStartup }
    >,
    Acknowledged | undefined
  >
  accountChanged: Exchange<
    ByAction<'accountChanged', { firstSignIn?: boolean; childrenOnly?: boolean }>,
    Acknowledged
  >
  firstSignIn: Exchange<ByAction<'firstSignIn', { childrenOnly?: boolean }>, Acknowledged>
  sessionExpired: Exchange<
    ByAction<'sessionExpired', { cause?: SessionLossCause }>,
    Acknowledged
  >
}

export type ContentMessageName = keyof ContentExchanges
export type ContentRequest = ContentExchanges[ContentMessageName]['request']

// --- What the side panel hears ----------------------------------------------
//
// The side panel's two onMessage listeners only listen and never answer: the
// background is the one replier. They hear the background's account broadcast
// (lib/panelAccountFence.ts) and overhear the page's `markKnown` request to the
// background, which reaches every extension page (ADR-053).

// ADR-147: the content script tells extension pages when the tab's current
// explanation language is set (by the popover or the panel). Nobody answers
// it; the background's "Unknown action" reply is not the panel's.
export type CurrentExplanationLanguageChanged = {
  type: 'currentExplanationLanguageChanged'
  explanationLanguage?: ExplanationLanguage
  switchEnabled?: boolean
}

export type ExplanationLanguageAuthorityChanged = {
  type: 'explanationLanguageAuthorityChanged'
}

export type StopPronunciationNotice = {
  type: 'stopPronunciation'
  tabId?: number
  requestId?: string
}

export type SidePanelNotice =
  | AccountInvalidatedMessage
  | BackgroundExchanges['markKnown']['request']
  | CurrentExplanationLanguageChanged
  | ExplanationLanguageAuthorityChanged
  | StopPronunciationNotice

export interface ReadingDocument {
  bookKey: string
  sourceUrl: string
}

export type SentencePinSession = { owner: string; binding: string }
export type SentencePinReply =
  | { ok: true; pinId: string; excerpt?: true; positionFailed?: true }
  | { ok: false; code: 'pin-limit' | 'write-failed' | 'disabled' | 'unavailable' | 'signed-out' }

// --- A request's name and its response -------------------------------------

type NameOf<Request> = Request extends { type: infer Name }
  ? Name
  : Request extends { action: infer Name }
    ? Name
    : never

export type BackgroundResponseOf<Request extends BackgroundRequest> =
  BackgroundExchanges[NameOf<Request> & BackgroundMessageName]['response']

export type ContentResponseOf<Request extends ContentRequest> =
  ContentExchanges[NameOf<Request> & ContentMessageName]['response']

// --- The names, as values ---------------------------------------------------
//
// `satisfies` rejects a name that is not in the contract, and the `Missing`
// checks reject a contract entry that is not in the list.

export const BACKGROUND_MESSAGE_NAMES = [
  'refreshPopupPolicy',
  'refreshThemePolicy',
  'setThemePreference',
  'getOneWord',
  'learningAccess',
  'getAnonymousEntry',
  'getPronunciationRecording',
  'cancelPronunciation',
  'prefetchDefinitions',
  'panelAccountFreshness',
  'openOptionsPage',
  'accountSignedOut',
  'getReviewWords',
  'GET_POPUP_SUMMARY',
  'markKnown',
  'recordWordLookup',
  'openSentencePanel',
  'locateSentence',
  'getSentencePinSession',
  'listSentencePinIds',
  'pinSentence',
  'pinnedExcerptResult',
  'pinnedExcerptInvalidated',
  'getExplanationLanguage',
  'recordPageWordLookup',
  'recordReadingPosition',
  'openReadingPosition',
  'resumeReadingPosition',
  'clearReadingPositionHandoff',
  'flushReadingPositions',
  'reportReadingProgress',
  'submitPageReport',
  'submitFeedback',
  'submitArticleChoice',
  'savePage',
  'removeSavedPage',
  'translateSentence',
  'translateWordInContext',
  'translateSentenceWithWords',
  'validateSession',
  'defineWordWithAI',
  'getPreferences',
  'updatePreferences',
  'openWebSignIn',
  'getAuthSession',
  'signOut',
  'debugStorage',
  'getSwLog',
  'shouldAutoEnable',
  'learningModeStatus',
  'pinHintDismissed',
  'SENTRY_ENVELOPE',
  'learningModeActivation',
  'probeDocumentDiscovery',
  'injectExactDocument',
  'relayExactDocument',
  'authorizeSelectedChild',
  'hello',
] as const satisfies readonly BackgroundMessageName[]

export const CONTENT_MESSAGE_NAMES = [
  'getReadingDocument',
  'dismissPagePopover',
  'stopPronunciation',
  'locateSentence',
  'beginPinnedExcerpt',
  'pinnedExcerptResult',
  'panelWordLookup',
  'captureGrantActivation',
  'activateLearningMode',
  'validateSelectedChild',
  'startSelectedChild',
  'cancelSelectedChild',
  'cancelSelectedStartup',
  'enxRun',
  'validateEnxRun',
  'enxStop',
  'autoEnableOnSignInReturn',
  'getLearningModeStatus',
  'chooseArticle',
  'useAutomaticArticle',
  'getArticleChoice',
  'getFeedbackContext',
  'getPageInfo',
  'refreshExplanationLanguagePreferences',
  'getCurrentExplanationLanguage',
  'setCurrentExplanationLanguage',
  'accountChanged',
  'firstSignIn',
  'sessionExpired',
] as const satisfies readonly ContentMessageName[]

type Missing<All, Listed> = Exclude<All, Listed>
type NoneMissing<T extends never> = T
export type BackgroundNamesAreComplete = NoneMissing<
  Missing<BackgroundMessageName, (typeof BACKGROUND_MESSAGE_NAMES)[number]>
>
export type ContentNamesAreComplete = NoneMissing<
  Missing<ContentMessageName, (typeof CONTENT_MESSAGE_NAMES)[number]>
>

export type AuthSessionUpdatedMessage = ByAction<
  'authSessionUpdated',
  { session: AuthSessionView }
>
