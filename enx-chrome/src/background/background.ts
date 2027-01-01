// ENX Background Script - Handles API communication and message routing
// Error reporting is src/lib/errorReporting.ts: a scoped client, never Sentry.init.

import { isServerPinId } from '@/lib/panelHistory'
import { READING_SESSION_KEY } from '@/lib/readingPositions'
import {
  hasCapturedSentenceDocument,
  ownsSentenceSource,
  validatedSentenceSource,
} from '@/lib/readingAnchor'
import { noteAutoEnableStartup } from '@/e2e-support/autoEnableStartup'
import { SENTRY_ENABLED } from '@/config/sentryBuild'
import { browserName, type BrowserIdentity } from '@/lib/browserName'
import { createErrorReporter } from '@/lib/errorReporting'
import { readThemePreference } from '@/config/preferences'
import { writeThemePreference } from './themePreferenceWriter'
import {
  refreshPopupPolicy,
  refreshThemePolicy,
  reconcileThemePolicy,
} from './themePolicy'
import { loadWorkerSdk } from './sentrySdk'
import { createEnvelopeForwarder } from './sentryForwarder'
import { readBuildEnv } from '@/config/buildEnv'
import { pinnedSentencesEnabled } from '@/config/pinnedSentences'
import { readingPositionsEnabled } from '@/config/readingPositions'
import {
  createDictionaryCache,
  openDictionaryCache,
} from '@/lib/dictionaryCache'
import { createDefinitionPrefetcher } from '@/lib/definitionPrefetch'
import {
  asExplanationLanguage,
  languageFromPreferences,
  storageLanguageForResponse,
  type ExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'
import {
  createAnonymousDeviceId,
  createEverSignedIn,
  createLearningAccess,
  mayTurnOnLearningMode,
  type KeyValueStorage,
} from '@/lib/learningAccess'
import { lookUpAnonymously } from '@/lib/anonymousLookup'
import { createPronunciationWorker } from '@/lib/pronunciationWorker'
import {
  definitionFromEntries,
  requestDictionaryEntries,
} from '@/lib/dictionaryEntries'
import {
  PREFERENCES_CACHE_KEY,
  isPreferences,
  publishPreferences,
  preferencesForOwner,
  type PreferencesData,
} from '@/lib/serverPreferences'
import { wordKey } from '@/lib/wordHighlight'
import { asSpanPairs } from '@/lib/spanPairs'
import {
  mapApiRequestFailure,
  NETWORK_ERROR_MESSAGE,
  SERVICE_UNAVAILABLE_MESSAGE,
} from '@/lib/apiRequestFailure'
import {
  classifyStatus,
  GATEWAY_RETRY_DELAYS_MS,
  IDEMPOTENT_RETRY_DELAYS_MS,
} from '@/lib/apiRequestRetry'
import { createRetryWaiter } from '@/lib/apiRequestWaiter'
import { decideSessionOutcome } from '@/lib/apiSessionOutcome'
import { ACCOUNT_SESSION_OWNER_KEY, createAccountSession, type Invalidation } from '@/lib/accountSession'
import { createReadingPositionWriter } from '@/lib/readingPositionWriter'
import { createReadingPositionHandoff } from './readingPositionHandoff'
import { createReadingPositionApi, type ReadingPositionContext } from './readingPositionApi'
import {
  createSessionTokenSource,
  SessionChanged,
} from '@/lib/sessionTokenSource'
import type { FeedbackSubmission } from '@/lib/feedback'
import type { ArticleChoiceReport } from '@/lib/articleChoiceShare'
import {
  ACCOUNT_CHANGED_MESSAGE,
  type AccountInvalidatedMessage,
  type PanelAccountFreshness,
} from '@/lib/panelAccountFence'
import {
  outcomeWithoutToken,
  SIGN_IN_SERVICE_UNREACHABLE_MESSAGE,
} from '@/lib/sessionSync'
import { SESSION_UNVERIFIED_MESSAGE } from '@/lib/signedOut'
import type { AuthClient } from '@/lib/auth'
import type { AuthSessionView, AuthorizationOutcome } from '@/lib/auth/types'
import type { AuthSessionUpdatedMessage } from '@/lib/messageContract'
import { selectWorkerAuth } from '@/lib/auth/selectWorkerAuth'
import { config } from '@/config/env'
import {
  LatestPageWordLookup,
  PendingSentenceContext,
  SentenceWordGloss,
  SentenceWordRequest,
  WordData,
} from '@/types'
import {
  heartbeat,
  readSwLog,
  recordWorkerBoot,
  swlog,
  WORKER_BOOTED_AT,
} from './swlog'
import {
  enqueueReport,
  flushQueue,
  localDate,
  utcOffsetMinutes,
  type StatsDelta,
} from './statsReporter'
import type { BillingInputs } from '@/lib/creditNotice'
import type { PopupSummary } from '@/lib/popupSummary'
import {
  captureGrantCandidate,
  enableOnNewlyGrantedSite,
  enableOnSignInReturn,
  reconcileAutoEnableScripts,
  shouldAutoEnable,
  watchAutoEnableDocuments,
} from './autoEnable'
import {
  autoEnableOnSignInReturnOnTab,
  getLearningModeStatusOnTab,
} from '@/lib/enableLearningMode'
import { sendToTab } from '@/lib/messaging'
import { createLearningModeActivation } from './learningModeActivation'
import { authorizeSelectedChild, chromeExactDocumentBrowser, handleExactDocumentOperation } from './documentOperations'
import {
  learningModeShortcut,
  runLearningModeCommand,
} from '@/lib/learningModeCommand'
import { applyStatus, dismissPinHint, maybeAskToPin, resetTab } from './badge'
import type { LearningModeStatus } from '@/lib/learningModeStatus'
import { isTargetLossTransition, type TargetLossEvidence } from '@/lib/learningModeActivation'
import {
  openTabSidePanel,
  latestPageWordKey,
  isTabSidePanelOpen,
  pendingSentenceKey,
  panelTabIdFromUrl,
  mayLocateOwningTab,
} from '@/lib/sidePanel'
import {
  removeTabSplitMembership,
  startSplitPartnerCache,
  updateTabSplitMembership,
} from '@/lib/splitViewPartnerCache'
import { createSplitViewSidePanel } from '@/lib/splitViewSidePanel'
import {
  chromePanelHistoryDeps,
  createPanelHistoryStore,
  type PanelHistoryStoreDeps,
} from '@/lib/panelHistoryStore'
import { welcomeTabAction, welcomeUrlPattern } from '@/lib/welcomeTab'

console.log('ENX Background script loaded')
console.log('🌐 Config environment:', config.environment)

// Records this worker instance's boot and how long the previous instance had
// been gone -- the only reliable way to observe MV3 service-worker eviction
// (see swlog.ts). Fire-and-forget; nothing downstream depends on it.
void recordWorkerBoot()

const sleep = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise(resolve => setTimeout(resolve, ms))

// ADR-015 / ADR-036: the build target selects the auth adapter; the worker
// holds one client and mints a fresh, short-lived session JWT per API call.
const authAdapter = selectWorkerAuth(config.auth)
let sessionGeneration = 0
// Refreshing the provider client after a mint failure is not an auth change.
let authenticationGeneration = 0
let authClientPromise: Promise<AuthClient> | null = null

// ADR-095: chrome.storage.local as the key-value store the anonymous-mode
// state lives in.
const localStore: KeyValueStorage = {
  get: async key => (await chrome.storage.local.get(key))?.[key],
  set: async (key, value) => {
    await chrome.storage.local.set({ [key]: value })
  },
}
let everSignedIn = createEverSignedIn(localStore)
const makeLearningAccess = () =>
  createLearningAccess({
    everSignedIn,
    sessionState: async () => {
      try {
        return (await getSyncedSession()).hasSession() ? 'present' : 'absent'
      } catch {
        return 'unknown'
      }
    },
    generation: () => sessionGeneration,
  })
let learningAccess = makeLearningAccess()
let anonymousDeviceId = createAnonymousDeviceId(localStore)

const pronunciationWorker = createPronunciationWorker({
  fetch: (input, init) => fetch(input, init),
  apiBaseUrl: config.apiBaseUrl,
  isAnonymous: () => learningAccess.isAnonymous(),
  learningAccessCurrent: () => learningAccess.current(),
  makeSignedInRequest: (endpoint, options, policy) =>
    makeApiRequest(endpoint, options, policy),
  notifyTabStop: (tabId, requestId) => {
    void chrome.tabs
      .sendMessage(tabId, { action: 'stopPronunciation', tabId, requestId })
      ?.catch(() => {})
  },
  notifyPanelStop: (tabId, requestId) => {
    void chrome.runtime
      .sendMessage({ type: 'stopPronunciation', tabId, requestId })
      ?.catch(() => {})
  },
})

const getAuthClient = (): Promise<AuthClient> => {
  if (!authClientPromise) {
    const current = Promise.resolve(authAdapter.createClient()).catch(error => {
      if (authClientPromise === current) authClientPromise = null
      throw error
    })
    authClientPromise = current
  }
  return authClientPromise
}

// Test-only: the cached Clerk client is module state that survives
// jest.resetAllMocks(), so a suite that needs a clean signed-in / signed-out
// starting point must flush it explicitly.
export const __resetClerkClientCacheForTests = (): void => {
  authenticationGeneration++
  resetAuthClient()
  confirmedPositionSession = undefined
  authAdapter.resetSessionChanges()
  pendingSessionSync = null
  accountSession = makeAccountSession()
  sessionTokenSource = makeSessionTokenSource()
  everSignedIn = createEverSignedIn(localStore)
  learningAccess = makeLearningAccess()
  anonymousDeviceId = createAnonymousDeviceId(localStore)
  resetAssumedExplanationLanguage()
  preferenceTail = Promise.resolve({ success: false })
  pendingPreferenceRead = undefined
}

// Test-only: a worker restart drops the writer's pending actions.
export const __restartReadingPositionWriterForTests = (): void => {
  readingPositions = makeReadingPositionWriter()
}

// Mitigation for a false "session expired": homelab still runs Clerk's
// *development* instance (see TASK-SPEC-enx-clerk-production-cutover.md).
// On a dev instance the Clerk adapter syncs the session by reading the
// website's `__clerk_db_jwt` dev-browser cookie and replaying it to Clerk's
// Frontend API; production instead shares a first-party cookie the worker can
// read synchronously. MV3 evicts an idle service worker, wiping
// `authClientPromise`; when a new event wakes it, `createClient()` runs
// `clerk.load()`, and if that Frontend API round-trip (authed with the synced
// dev-browser JWT) is slow, transiently fails, or the cookie hasn't propagated
// yet, the client resolves with *no session* and throws no error -- even though
// the user is still signed in on the website.
//
// So: when the first client has no session, rebuild it from scratch a few
// times with backoff (each rebuild re-runs clerk.load() -> re-reads the
// website cookie) before concluding the session is genuinely gone. Only a
// still-empty session after every retry is treated as a real logout. The real
// fix is the production Clerk cutover; this just stops a stale/slow dev-browser
// sync from surfacing as "Session Expired" mid-reading.
export const SESSION_SYNC_RETRY_DELAYS_MS =
  config.environment === 'test' ? [0, 0, 0] : [200, 500, 1000]

// Single-flight (#15): a page load fires many lookups at once into a
// just-woken worker. Without this, each caller runs its own retry loop and
// they interleave at the `await`, every one nulling and rebuilding
// `authClientPromise` -- N overlapping clerk.load() round-trips per retry
// round, enough to trip dev-instance rate limiting. Concurrent callers now
// share one sync; it is cleared once settled, so a later call (e.g. after the
// user signs in) gets a fresh attempt instead of a pinned "signed out".
let sessionSyncInFlight: Promise<AuthClient> | null = null

// Supersedes the syncs in flight; their callers join the next one.
const supersedeSessionSync = () => {
  sessionGeneration++
  sessionSyncInFlight = null
}

const resetAuthClient = () => {
  supersedeSessionSync()
  authClientPromise = null
  authAdapter.invalidateSessionSnapshot()
}

// Thrown when a sync came back without a session Clerk confirmed is gone
// (#688). The owner is left alone: only a confirmed sync is observed.
class SessionSyncUnconfirmed extends Error {
  constructor() {
    super('Session sync unconfirmed')
  }
}

const syncAndObserveSession = async (quiet = false): Promise<AuthClient> => {
  const requested = sessionGeneration
  const clerk = await syncSession(quiet)
  if (requested !== sessionGeneration) throw new SessionChanged()
  const sync = await clerk.classifySession()
  if (requested !== sessionGeneration) throw new SessionChanged()
  if (sync !== 'present') await clearPositionSession()
  if (requested !== sessionGeneration) throw new SessionChanged()
  if (sync === 'unconfirmed') throw new SessionSyncUnconfirmed()
  const owner = clerk.subject()
  await accountSession.observe(owner)
  if (requested !== sessionGeneration) throw new SessionChanged()
  if (sync === 'present' && readingSessionEnabled()) {
    const providerSessionId = clerk.sessionId?.() ?? null
    if (!owner || (clerk.sessionId && !providerSessionId)) await clearPositionSession()
    else await confirmPositionSession(owner, providerSessionId, requested)
  }
  if (requested !== sessionGeneration) throw new SessionChanged()
  if (clerk.hasSession()) await markSignedIn(quiet)
  return clerk
}

// Set once anyone was told to read anonymously; survives a worker restart.
const ANONYMOUS_READER_KEY = 'enx-anonymous-reader'

// ADR-162: a first sign-in is not always an account change. Wait for the
// notification acknowledgements, which cannot depend on this session sync.
const markSignedIn = async (quiet: boolean) => {
  try {
    const first = !(await everSignedIn.isSet())
    await everSignedIn.mark()
    const read = first
      ? await chrome.storage.session.get(ANONYMOUS_READER_KEY)
      : undefined
    if (read?.[ANONYMOUS_READER_KEY]) {
      await sendToAllTabs({ action: 'firstSignIn' }, true)
    }
  } catch (error) {
    if (!quiet) console.warn('[ENX] could not store the signed-in flag:', error)
  }
}

// Tabs without an injected content script are tolerated.
const sendToAllTabs = async (
  message: { action: string; cause?: string; firstSignIn?: true },
  coordinateSignIn = false
) => {
  const tabs = await chrome.tabs.query({})
  await Promise.allSettled(
    tabs
      .filter(tab => tab.id !== undefined)
      .map(async ({ id }) => {
        if (!coordinateSignIn) return chrome.tabs.sendMessage(id!, message)
        // A broadcast can resolve on a child's reply. Wait for the tab owner
        // to reserve its status before the sign-in return reads it.
        await chrome.tabs.sendMessage(id!, message, { frameId: 0 }).catch(() => {})
        return chrome.tabs.sendMessage(id!, { ...message, childrenOnly: true })
      })
  )
}

// Session notifications can supersede a check without changing accounts. Join the
// latest check; the request's account scope decides whether its eventual
// identity is still safe for the original caller.
const joinLatestCheck = (error: unknown, quiet = false): Promise<AuthClient> => {
  if (error instanceof SessionChanged) return getSyncedSession(quiet)
  throw error
}

const getSyncedSession = (quiet = false): Promise<AuthClient> => {
  const pending = pendingSessionSync
  if (pending) return pending.catch(error => joinLatestCheck(error, quiet))
  if (!sessionSyncInFlight) {
    const current = syncAndObserveSession(quiet)
      .catch(error => joinLatestCheck(error, quiet))
      .finally(() => {
        if (sessionSyncInFlight === current) sessionSyncInFlight = null
      })
    sessionSyncInFlight = current
  }
  return sessionSyncInFlight
}

let pendingSessionSync: Promise<AuthClient> | null = null

const syncSession = async (quiet: boolean): Promise<AuthClient> => {
  const requested = sessionGeneration
  let clerk = await getAuthClient()
  if (requested !== sessionGeneration) throw new SessionChanged()
  if (clerk.hasSession()) return clerk

  for (
    let attempt = 1;
    attempt <= SESSION_SYNC_RETRY_DELAYS_MS.length;
    attempt++
  ) {
    await sleep(SESSION_SYNC_RETRY_DELAYS_MS[attempt - 1])
    if (requested !== sessionGeneration) throw new SessionChanged()
    authClientPromise = null
    clerk = await getAuthClient()
    if (requested !== sessionGeneration) throw new SessionChanged()
    if (clerk.hasSession()) {
      if (!quiet) swlog(
        `clerk session recovered on retry ${attempt} ` +
          `(+${Date.now() - WORKER_BOOTED_AT}ms since worker boot)`
      )
      return clerk
    }
  }

  if (!quiet) swlog(
    `clerk session still empty after ${SESSION_SYNC_RETRY_DELAYS_MS.length} ` +
      `retries (+${Date.now() - WORKER_BOOTED_AT}ms since worker boot)`,
    'warn'
  )
  return clerk
}

// getToken() can also fail transiently on its own; the delays between mint
// retries are chosen here by environment (#688).
const GET_TOKEN_RETRY_DELAYS_MS =
  config.environment === 'test' ? [0, 0] : [300, 700]

const makeSessionTokenSource = () =>
  createSessionTokenSource({
    getSyncedClerk: getSyncedSession,
    resetClerkSession: resetAuthClient,
    capture: () => accountSession.capture(),
    sleep,
    swlog,
    getTokenRetryDelaysMs: GET_TOKEN_RETRY_DELAYS_MS,
  })
let sessionTokenSource = makeSessionTokenSource()

const getSessionToken: typeof sessionTokenSource.getSessionToken = opts =>
  sessionTokenSource.getSessionToken(opts)

const isSignedIn = async (): Promise<boolean> => {
  try {
    return (await getSyncedSession()).hasSession()
  } catch (error) {
    console.error('Clerk session check failed:', error)
    return false
  }
}

const signedInUserId = async (): Promise<string | null> => {
  try {
    return (await getSyncedSession()).subject()
  } catch {
    return null
  }
}

// A confirmed subject is usable only while both authentication fences hold.
const captureAuthenticatedAccount = () => {
  const sameAccount = accountSession.capture()
  const generation = sessionGeneration
  const current = () => sameAccount() && generation === sessionGeneration
  const subject = async () => {
    try {
      const clerk = await getSyncedSession()
      return current() && clerk.hasSession() ? clerk.subject() : null
    } catch {
      return null
    }
  }
  return { current, subject }
}

// ADR-117: errors from the worker go to Sentry when the build carries it. The
// user is whoever Clerk says is signed in at the moment of the error.
const workerSdkLoader = SENTRY_ENABLED ? loadWorkerSdk : undefined
const errorReporter = createErrorReporter(
  'worker',
  signedInUserId,
  workerSdkLoader
)
// Content scripts hand their error envelopes to the worker to post.
const forwardSentryEnvelope = createEnvelopeForwarder(
  readBuildEnv('VITE_SENTRY_DSN'),
  workerSdkLoader
)

const makeReadingPositionWriter = () =>
  createReadingPositionWriter({
    put: async (account, bookKey, anchor) => {
      const result = await readingPositionApi.put(account, bookKey, anchor)
      if (result.ok) return { ok: true }
      if (result.code === 'session-changed') return { ok: false, code: 'signed-out' }
      if (result.code === 'disabled') return { ok: false, code: 'disabled' }
      return { ok: false, code: 'write-failed' }
    },
  })
let readingPositions = makeReadingPositionWriter()

const senderPanelTab = (sender: chrome.runtime.MessageSender) =>
  sender.url?.split('?')[0] === chrome.runtime.getURL('sidepanel.html')
    ? panelTabIdFromUrl(sender.url)
    : undefined

const pinnedSentencesPath = '/api/pinned-sentences'

const canUseOwningPanel = async (
  tabId: number,
  sender: chrome.runtime.MessageSender
) => {
  try {
    return mayLocateOwningTab(
      tabId,
      await chrome.tabs.query({}),
      sender.tab?.id
    )
  } catch {
    return false
  }
}

const currentReadingDocument = async (tabId: number) => {
  const [frame] = await chromeExactDocumentBrowser().probe(tabId, true)
  if (frame?.frameId !== 0) return null
  const { documentId } = frame
  const page = await sendToTab(tabId, { action: 'getReadingDocument' }, { documentId })
  return page ? { ...page, documentId } : null
}

// What each tab hears about an invalidation (#236). A lost session keeps an
// open word popover, signed out; `cause` tells a confirmed 401 (error badge)
// from a sign-out observed elsewhere (badge off).
const invalidationMessage = (cause: Invalidation) => {
  switch (cause) {
    case 'expired':
      return { action: 'sessionExpired', cause: 'expired' }
    case 'lost':
      return { action: 'sessionExpired', cause: 'signed-out' }
    default:
      return { action: 'accountChanged' }
  }
}

// A page with learning mode off can still hold a successful review list.
// Notify all tabs and tolerate pages without an injected content script.
// Extension pages (the side panel) hear the raw cause, and none may be open.
const notifyAccountChange = async (cause: Invalidation, fromSignedOut?: boolean) => {
  const pages: AccountInvalidatedMessage = {
    action: 'accountInvalidated',
    cause,
  }
  const notifyPages = Promise.resolve().then(() =>
    chrome.runtime.sendMessage(pages)
  )
  const notifyTabs = async () => {
    const firstSignIn = cause === 'switched' && fromSignedOut &&
      !(await everSignedIn.isSet().catch(() => true)) &&
      (await chrome.storage.session.get(ANONYMOUS_READER_KEY).catch(() => undefined))?.[ANONYMOUS_READER_KEY] === true
    await sendToAllTabs({
      ...invalidationMessage(cause),
      ...(firstSignIn && { firstSignIn: true }),
    }, firstSignIn)
  }
  await Promise.allSettled([notifyPages, notifyTabs()])
}

const makeAccountSession = () =>
  createAccountSession({
    readOwner: async () => {
      const owner = (
        await chrome.storage.session.get(ACCOUNT_SESSION_OWNER_KEY)
      )?.[ACCOUNT_SESSION_OWNER_KEY]
      return typeof owner === 'string' || owner === null ? owner : undefined
    },
    writeOwner: async owner => {
      await chrome.storage.session.set({ [ACCOUNT_SESSION_OWNER_KEY]: owner })
    },
    invalidate: async (cause, fromSignedOut) => {
      dictionaryCacheGeneration++
      resetAssumedExplanationLanguage()
      // Fence readers immediately while an interrupted publication is discarded.
      await Promise.all([
        notifyAccountChange(cause, fromSignedOut),
        pendingPreferencePublication,
        clearPositionSession(),
        ...(readingPositionsEnabled()
          ? [readingPositionHandoff.clearAccount().catch(() => {})]
          : []),
      ])
    },
  })
let accountSession = makeAccountSession()

const handleSessionExpiry = async () => {
  console.log('Session expired (401 from API)')
  supersedeSessionSync()
  await accountSession.clear('expired')
}

// Provider notifications wake an evicted MV3 worker. Fence the previous
// observation immediately and share the pending synchronization with callers.
authAdapter.registerSessionChangeListener({
  cachedClient: () => authClientPromise,
  synchronize: () => {
    resetAuthClient()
    return syncAndObserveSession()
  },
  onChange: pending => {
    authenticationGeneration++
    supersedeSessionSync()
    // Logto reports sign-in and sign-out operations, with no provider session ID.
    // Clerk reports cookie changes, which can refresh an existing session.
    const cleared = config.auth.provider === 'logto' ? clearPositionSession() : undefined
    // A provider may start a new observation before its earlier one settles.
    // Even a rejected earlier observation must join the currently pending one.
    const current: Promise<AuthClient> = pending
      .then(
        async client => {
          await cleared
          return pendingSessionSync === current ? client : getSyncedSession()
        },
        async error => {
          if (pendingSessionSync !== current) return getSyncedSession()
          await clearPositionSession()
          throw error
        }
      )
      .finally(() => {
        if (pendingSessionSync === current) pendingSessionSync = null
      })
    pendingSessionSync = current
    return current
      .catch(joinLatestCheck)
      .then(() => {})
      .catch(error => {
        console.error('Could not check changed account session:', error)
      })
  },
})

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

// The session flags a message handler passes on from a failed request, so
// the surface that asked can show the sign-in prompt or fence the reply.
const sessionFlags = (response: ApiRequestResult) => ({
  sessionExpired: response.sessionExpired,
  sessionUnverified: response.sessionUnverified,
  accountGeneration: response.accountGeneration,
})

export {
  SERVICE_UNAVAILABLE_MESSAGE,
  NETWORK_ERROR_MESSAGE,
  GATEWAY_RETRY_DELAYS_MS,
  IDEMPOTENT_RETRY_DELAYS_MS,
}

export interface ApiRequestPolicy {
  retry?: boolean
  // false: a gateway 503 is answered at once (the prefetch, which no one
  // waits on, asks again on the click instead).
  gatewayRetry?: boolean
  // An operation admitted before entering this helper can supply its fence.
  current?: () => boolean
  privateRequest?: { owner: string; route: 'reading-positions' | 'pinned-sentences' }
}

const isNetworkFailure = (error: unknown): boolean =>
  error instanceof TypeError && error.message.includes('Failed to fetch')

// Capture at receipt, before awaiting or queuing work for the initiating owner.
export const captureReadingPositionContext = (owner: string): ReadingPositionContext => {
  const sameAccount = accountSession.capture()
  const generation = authenticationGeneration
  return { owner, current: () => sameAccount() && generation === authenticationGeneration }
}

const readingSessionEnabled = () => readingPositionsEnabled() || pinnedSentencesEnabled()
interface PositionSession {
  owner: string
  providerSessionId: string | null
  binding: string
}

// Session storage outlives MV3 idle eviction. Only a confirmed provider
// observation may restore the saved binding into this worker.
let confirmedPositionSession: PositionSession | null | undefined
let positionSessionTail = Promise.resolve()
const updatePositionSession = (update: () => Promise<void>) => {
  positionSessionTail = positionSessionTail.then(update).catch(() => {
    console.warn('[ENX] Could not store the reading position session')
  })
  return positionSessionTail
}

const clearPositionSession = () => {
  if (!readingSessionEnabled()) return
  confirmedPositionSession = null
  return updatePositionSession(async () => {
    await chrome.storage.session.set({ [READING_SESSION_KEY]: null })
  })
}

const confirmPositionSession = (
  owner: string,
  providerSessionId: string | null,
  requested: number
) => updatePositionSession(async () => {
  if (requested !== sessionGeneration) return
  const saved = confirmedPositionSession === undefined
    ? (await chrome.storage.session.get(READING_SESSION_KEY))?.[READING_SESSION_KEY]
    : confirmedPositionSession
  if (requested !== sessionGeneration) return
  if (
    saved && typeof saved === 'object' &&
    'owner' in saved && saved.owner === owner &&
    'providerSessionId' in saved && saved.providerSessionId === providerSessionId &&
    'binding' in saved && typeof saved.binding === 'string'
  ) {
    confirmedPositionSession = { owner, providerSessionId, binding: saved.binding }
    return
  }
  const next = { owner, providerSessionId, binding: crypto.randomUUID() }
  confirmedPositionSession = null
  await chrome.storage.session.set({ [READING_SESSION_KEY]: next })
  if (requested === sessionGeneration) confirmedPositionSession = next
})

const capturePositionDelivery = (binding: string) => {
  const sameAccount = accountSession.capture()
  const generation = authenticationGeneration
  const receivedCurrent = () => sameAccount() && generation === authenticationGeneration
  const current = () => confirmedPositionSession?.binding === binding
  const subject = async () => {
    const owner = await signedInUserId()
    return receivedCurrent() && current() && confirmedPositionSession?.owner === owner
      ? owner
      : null
  }
  return { subject, current, receivedCurrent }
}

// An admitted excerpt follows its login binding across cookie refreshes.
// If another observation starts while we wait, check the settled session again.
const settledPositionSubject = async (binding: string): Promise<string | null> => {
  for (;;) {
    const generation = sessionGeneration
    const owner = await signedInUserId()
    if (generation === sessionGeneration) {
      const session = confirmedPositionSession
      return session?.binding === binding && session?.owner === owner ? owner : null
    }
  }
}

// API request helper
export const makeApiRequest = async (
  endpoint: string,
  options: RequestInit = {},
  { retry = false, gatewayRetry = true, current = () => true, privateRequest }: ApiRequestPolicy = {}
): Promise<ApiRequestResult> => {
  // An API call proves the worker is alive; refresh the heartbeat so the next
  // cold boot can report how long this instance had been gone (swlog.ts).
  void heartbeat()

  // ADR-095: a browser that never signed in has no session to lose, so an
  // account request is refused quietly, with no session-expired broadcast.
  if (!privateRequest && await learningAccess.isAnonymous()) {
    return {
      success: false,
      error: 'Your session has expired. Please login again.',
      sessionExpired: true,
    }
  }

  // Two kinds of replay. A 401 is almost always an expired session JWT
  // served from clerk-js's cache (see getSessionToken) -- force a fresh mint
  // and replay once. A request never goes out without a token (#688), so a
  // 401 on that replay was refused with a fresh one (#686). A gateway 503
  // (see GATEWAY_RETRY_DELAYS_MS) is replayed after a short wait.
  //
  // A request made while a session change is being synced waits for that
  // sync (#743): its token and account scope come from the account it
  // settled on, never from the stale client.
  const pending = pendingSessionSync
  const join = (error: unknown) => joinLatestCheck(error, Boolean(privateRequest))
  const synced = pending
    ? await pending.catch(join).catch(() => undefined)
    : undefined
  const requestIsCurrent = accountSession.capture()
  const requestGeneration = accountSession.generation()
  // A response that lands while a session change is being synced is applied
  // only once that sync has said whose session it is now.
  const waitForSessionChange = async () => {
    const pending = pendingSessionSync
    if (pending) await pending.catch(join).catch(() => {})
  }
  const assertCurrent = () => {
    if (!current() || !requestIsCurrent()) throw new SessionChanged()
  }
  const report = (outcome: string) => swlog(`${privateRequest?.route}: ${outcome}`)
  let forceRefresh = false
  const waitToRetry = createRetryWaiter({
    policy: { retry, gatewayRetry },
    endpoint,
    sleep,
    log: privateRequest ? () => report('retrying') : swlog,
  })

  try {
    for (let attempt = 1; ; attempt++) {
      assertCurrent()
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        // Every call carries the user's UTC offset so the server can file
        // what it counts under the user's own calendar day (ADR-029
        // Decision 7a). It is on the shared helper rather than on the
        // lookup call because "which day is it for this user" is a property
        // of the caller, not of one endpoint -- and because a lookup that
        // silently lands on yesterday is invisible until someone reads a
        // chart and finds it wrong.
        'X-Enx-Tz-Offset': String(utcOffsetMinutes()),
        ...((options.headers as Record<string, string>) || {}),
      }

      const session = await getSessionToken({
        forceRefresh,
        synced: attempt === 1 ? synced : undefined,
        scope: privateRequest && { owner: privateRequest.owner, current, report },
      })
      const token = session.token
      const withoutToken = outcomeWithoutToken(session.recheck ?? session.sync)
      const outcome = decideSessionOutcome(
        token
          ? { phase: 'before-send', token: true }
          : { phase: 'before-send', token: false, withoutToken }
      )
      if (outcome !== 'send' && !privateRequest) {
        swlog(
          `no session token for ${options.method ?? 'GET'} ${endpoint}: ` +
            `${session.failedMints} failed getToken() attempts` +
            (session.lastMintError
              ? ` (last error: ${session.lastMintError})`
              : '') +
            `, sync=${session.sync}, recheck=${session.recheck ?? 'none'}, ` +
            `forceRefresh=${forceRefresh} -> ${withoutToken}`,
          'warn'
        )
      }
      await waitForSessionChange()
      assertCurrent()
      if (!session.isCurrent()) throw new SessionChanged()
      if (!token) {
        if (privateRequest) {
          report('no session token')
          return { success: false }
        }
        if (outcome === 'transient') {
          return { success: false, error: SIGN_IN_SERVICE_UNREACHABLE_MESSAGE }
        }
        // Observing the signed-out sync fenced a signed-in owner's request
        // as lost; with no owner to fence, the session expires here.
        await handleSessionExpiry()
        throw new Error('Session expired')
      }
      headers['Authorization'] = `Bearer ${token}`

      let response: Response
      try {
        response = await fetch(`${config.apiBaseUrl}${endpoint}`, {
          ...options,
          headers,
        })
      } catch (error) {
        if (privateRequest) assertCurrent()
        if (
          (privateRequest || isNetworkFailure(error)) &&
          (await waitToRetry('network failure', 'network failure'))
        ) {
          continue
        }
        if (!privateRequest) throw error
        report('network failure')
        return { success: false, networkError: true }
      }

      await waitForSessionChange()
      assertCurrent()

      if (!privateRequest) console.log(
        `API response status: ${response.status} ${response.statusText}`
      )

      if (!response.ok) {
        const sessionOutcome = decideSessionOutcome({
          phase: 'after-response',
          status: response.status,
          forcedReplayBegan: forceRefresh,
        })
        if (sessionOutcome !== 'continue') {
          // Body tells stale-token ("token expired") from a config/signature
          // problem ("invalid token"); log it plus how long the worker has
          // been up (a real logout can 401 with a token too, but not right
          // after other calls in the same worker succeeded).
          if (!privateRequest) {
            const body = await response.text().catch(() => '')
            await waitForSessionChange()
            assertCurrent()
            swlog(
              `401 from ${endpoint}: ` +
                `forceRefresh=${forceRefresh}, attempt=${attempt}, ` +
                `+${Date.now() - WORKER_BOOTED_AT}ms since worker boot; body=${body.slice(0, 200)}`,
              'warn'
            )
          }

          if (sessionOutcome === 'replayWithFreshToken') {
            if (privateRequest) report('refreshing rejected credential')
            else swlog('retrying once with a force-refreshed Clerk token', 'warn')
            forceRefresh = true
            continue
          }

          // An enx-api 401 alone never ends the session (#686, #688).
          if (privateRequest) report('refreshed credential rejected')
          else swlog(
            `session unverified: ${endpoint} refused the freshly minted ` +
              `Clerk token …${token.slice(-8)}; keeping the account session`,
            'warn'
          )
          return {
            success: false,
            error: SESSION_UNVERIFIED_MESSAGE,
            sessionUnverified: true,
            accountGeneration: requestGeneration,
          }
        }

        // A scoped client needs to classify the disabled response before retrying.
        if (
          !privateRequest &&
          await waitToRetry(
            classifyStatus(response.status),
            `HTTP ${response.status}`
          )
        ) {
          continue
        }

        // A body that is not JSON is read as no body.
        let body: unknown
        try {
          body = await response.json()
        } catch {
          body = undefined
        }
        const { result, event } = mapApiRequestFailure({
          status: response.status,
          statusText: response.statusText,
          body,
          retryAfter: response.headers?.get('Retry-After') ?? null,
        })
        if (privateRequest) {
          await waitForSessionChange()
          assertCurrent()
          const disabled = response.status === 503 && result.code === 'feature_disabled'
          if (!disabled && await waitToRetry(classifyStatus(response.status), 'server failure')) continue
          report(disabled ? 'feature disabled' : 'HTTP failure')
          return result
        }
        if (await waitToRetry(event, 'gateway 503')) continue

        // Returned directly (not thrown) so response.status survives into
        // ApiRequestResult -- the catch block below only handles genuine
        // exceptions (network failure, session expiry) that never got a
        // real HTTP status.
        return result
      }

      if (forceRefresh && !privateRequest) {
        swlog(`${endpoint} succeeded after force-refreshing the Clerk token`)
      }
      const data = await response.json().catch(error => {
        if (!privateRequest) throw error
        return undefined
      })
      await waitForSessionChange()
      assertCurrent()
      if (privateRequest) report(data === undefined ? 'malformed JSON' : 'HTTP success')
      else console.log('API response data:', data)
      return { success: true, data, ...(privateRequest && { status: response.status }) }
    }
  } catch (error) {
    if (privateRequest) {
      if (error instanceof SessionChanged) {
        report('request fenced')
        return { success: false, fenced: true }
      }
      report('request failed')
      return { success: false }
    }
    console.error('API request failed:', error)

    // A request the account fence stopped (#236): its session was lost
    // unless the latest invalidation switched to another signed-in account,
    // which is an ordinary failure for whoever asked.
    if (
      error instanceof SessionChanged ||
      (error instanceof Error && error.message === 'Session expired')
    ) {
      return accountSession.sessionLost()
        ? {
            success: false,
            error: 'Your session has expired. Please login again.',
            sessionExpired: true,
          }
        : { success: false, error: ACCOUNT_CHANGED_MESSAGE }
    }

    // Network errors
    if (isNetworkFailure(error)) {
      // In development the cause is usually the build's API host being down;
      // keep that detail in the log.
      swlog(
        `network failure reaching ${config.apiBaseUrl}${endpoint} -- is the API server up?`,
        'warn'
      )
      return {
        success: false,
        error: NETWORK_ERROR_MESSAGE,
        networkError: true,
      }
    }

    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : 'Translation service temporarily unavailable',
    }
  }
}

export const readingPositionApi = createReadingPositionApi(makeApiRequest)

// ADR-047 Decision 1: a fresh install lands on enx-ui's /welcome. A user who
// came from /welcome to the store still has it open, so switch back to it.
const openWelcomePage = async (
  reason: chrome.runtime.InstalledDetails['reason']
): Promise<void> => {
  const base = config.frontendBaseUrl
  const tabs =
    reason === 'install'
      ? await chrome.tabs.query({ url: welcomeUrlPattern(base) })
      : []
  const action = welcomeTabAction(reason, base, tabs)
  if (action.kind === 'open') {
    await chrome.tabs.create({ url: action.url })
  } else if (action.kind === 'focus') {
    await chrome.tabs.update(action.tabId, { active: true })
    await chrome.windows.update(action.windowId, { focused: true })
  }
}

// Handle extension installation
chrome.runtime.onInstalled.addListener(async details => {
  console.log('ENX Extension installed:', details.reason)

  if (details.reason === 'install') {
    console.log('ENX Extension installed for the first time')
    // Initialize storage
    await chrome.storage.local.set({
      enxEnabled: false,
      wordCache: {},
    })
  } else if (details.reason === 'update') {
    console.log('ENX Extension updated')
  }

  await openWelcomePage(details.reason).catch(error =>
    console.error('Failed to open /welcome:', error)
  )

  // Warm the Clerk client (syncs the session from the website via syncHost).
  void getAuthClient()

  // Trigger path② (spec §3.2): a right-click menu item is a Chrome-approved
  // user gesture source, same as an actual click, so sidePanel.open() called
  // from its onClicked handler is reliable -- unlike forwarding a content
  // script's click through runtime.sendMessage (trigger path③).
  chrome.contextMenus.create(
    {
      id: 'enx-open-sentence-panel',
      title: 'Open sentence translation panel',
      contexts: ['action'],
    },
    () => {
      // Re-registering an existing id throws via chrome.runtime.lastError
      // (not a JS exception) on repeated onInstalled "update" events; that's
      // expected, not an error worth surfacing.
      if (chrome.runtime.lastError) {
        console.debug('contextMenus.create:', chrome.runtime.lastError.message)
      }
    }
  )
})

// adr-039: keep the per-site auto-enable scripts in line with the optional
// host permissions the user granted. Registration happens here rather than in
// the popup, which Chrome may close while its permission dialog is up.
let autoEnableRegistration = Promise.resolve()
const reconcileAutoEnable = () =>
  (autoEnableRegistration = autoEnableRegistration
    .then(reconcileAutoEnableScripts)
    .catch(error =>
      console.error('Failed to reconcile auto-enable scripts:', error)
    ))
chrome.permissions.onAdded.addListener(async added => {
  await enableOnNewlyGrantedSite(added ?? {}, {
    learningAccess: () => learningAccess.current(),
    reconcile: reconcileAutoEnable,
    capture: captureGrantCandidate,
  }).catch(error =>
    console.error('Failed to turn on a newly granted site:', error)
  )
})
chrome.permissions.onRemoved.addListener(reconcileAutoEnable)
const startAutoEnableDiscovery = () => scanAutoEnableDocuments()
chrome.runtime.onStartup.addListener(startAutoEnableDiscovery)
// Covers updates too: the hashed content-script bundle is renamed.
chrome.runtime.onInstalled.addListener(startAutoEnableDiscovery)
chrome.runtime.onStartup.addListener(reconcileThemePolicy)
chrome.runtime.onInstalled.addListener(reconcileThemePolicy)
reconcileThemePolicy()

// The page's origin comes from Chrome's sender info, never from the message.
// Signed out, auto-enabling would only put a session notice on every page, so
// it answers false -- but the badge says why (adr-046 Decision 7).
const handleShouldAutoEnable = async (
  sender: chrome.runtime.MessageSender
): Promise<boolean> => {
  if (typeof __ENX_E2E__ !== 'undefined' && __ENX_E2E__) {
    noteAutoEnableStartup('listening', sender.documentId)
  }
  const origin = sender.origin ?? sender.tab?.url
  if (!(await shouldAutoEnable(origin))) return false
  if (mayTurnOnLearningMode(await learningAccess.current())) return true
  const tabId = topFrameTabId(sender)
  if (tabId !== undefined) {
    await publishBadgeStatus(tabId, { status: 'error', reason: 'signed-out' })
  }
  return false
}

// adr-046: the badge belongs to the tab, so only its top frame may set it,
// and the tab comes from Chrome's sender info, never from the message.
const topFrameTabId = (
  sender: chrome.runtime.MessageSender
): number | undefined => (sender.frameId === 0 ? sender.tab?.id : undefined)

const readingPositionHandoff = createReadingPositionHandoff({
  account: captureAuthenticatedAccount,
  open: readingPositionApi.resume,
  liveDocument: currentReadingDocument,
  topFrameTabId,
})

const LEARNING_MODE_STATUSES = new Set(['off', 'processing', 'ready', 'error'])

const handleLearningModeStatus = async (
  status: LearningModeStatus | undefined,
  sender: chrome.runtime.MessageSender,
  targetLoss?: TargetLossEvidence
): Promise<{ success: boolean; showPinHint?: boolean; error?: string }> => {
  const tabId = topFrameTabId(sender)
  if (tabId === undefined) {
    return { success: false, error: 'Not a top-level tab frame' }
  }
  if (!status || !LEARNING_MODE_STATUSES.has(status.status)) {
    return { success: false, error: 'Unknown learning mode status' }
  }
  if (targetLoss) {
    const generation = badgeGeneration.get(tabId)
    if (status.status !== 'off' || !sender.documentId || !isTargetLossTransition(targetLoss) ||
        !(await learningModeActivation.matchesDocumentEvidence(tabId, sender.documentId, targetLoss.after)) ||
        badgeGeneration.get(tabId) !== generation) {
      return { success: false }
    }
  }
  if (
    typeof __ENX_E2E__ !== 'undefined' &&
    __ENX_E2E__ &&
    status.status === 'ready'
  ) {
    noteAutoEnableStartup('learning-ready', sender.documentId)
  }
  await publishBadgeStatus(tabId, status)
  // Decision 6: an unpinned icon hides the badge; ask once it has news.
  const showPinHint = status.status === 'ready' && (await maybeAskToPin())
  return { success: true, showPinHint }
}

// Decision 4: Chrome keeps a per-tab badge across navigations, so drop it
// when the tab starts loading; the new page's content script reports afresh.
// ADR-088 Decision 3: an in-page SPA navigation also fires `loading`, and
// the content script's ready report can race that reset. After clearing,
// ask the still-living content script; re-apply when learning mode is on.
// A full navigation has no receiver, so the badge stays cleared until the
// new page reports.
// A per-tab generation (bumped by every reset and every status report) lets a
// delayed re-ask reply be dropped when anything newer touched the badge.
const badgeGeneration = new Map<number, number>()
const bumpBadgeGeneration = (tabId: number): number => {
  const next = (badgeGeneration.get(tabId) ?? 0) + 1
  badgeGeneration.set(tabId, next)
  return next
}

const restoreBadgeAfterLoad = async (tabId: number): Promise<void> => {
  const generation = bumpBadgeGeneration(tabId)
  await resetTab(tabId)
  const status = await getLearningModeStatusOnTab(tabId)
  if (badgeGeneration.get(tabId) !== generation) return
  if (status.status !== 'off') await applyStatus(tabId, status)
}

const publishBadgeStatus = (tabId: number, status: LearningModeStatus) => {
  bumpBadgeGeneration(tabId)
  return applyStatus(tabId, status)
}

const learningModeActivation = createLearningModeActivation(publishBadgeStatus)
chrome.tabs.onActivated.addListener(({ tabId, windowId }) =>
  learningModeActivation.tabActivated(tabId, windowId)
)

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  const loading = changeInfo.status === 'loading'
  if (loading || changeInfo.url) learningModeActivation.invalidateTab(tabId)
  if ((loading || changeInfo.url) && readingPositionsEnabled()) {
    void readingPositionHandoff.documentChanged(tabId, changeInfo.url, loading).catch(() => {})
  }
  if (!loading) return
  restoreBadgeAfterLoad(tabId).catch(error =>
    console.debug('badge: reset failed (tab gone?)', error)
  )
})

const {
  cleanupSplitPanelRegistrations,
  handleSplitSidePanelClosed,
  openTabSidePanelForSplit,
} = createSplitViewSidePanel(chrome.sidePanel, openTabSidePanel)

// ADR-089: keep the Split View partner cache current. Take the former
// partner before updating, then disable registrations that no longer point
// at a tab in the same split.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!('splitViewId' in changeInfo)) return
  const windowId = tab.windowId
  if (windowId === undefined) return
  const formerPartner = updateTabSplitMembership(
    tabId,
    changeInfo.splitViewId,
    windowId
  )
  const candidates = [tabId]
  if (formerPartner !== undefined) candidates.push(formerPartner)
  const run = async () => {
    if (formerPartner === undefined) {
      const tabs = await chrome.tabs.query({ windowId })
      candidates.push(
        ...tabs.flatMap(tab => (tab.id === undefined ? [] : [tab.id]))
      )
    }
    await cleanupSplitPanelRegistrations(candidates)
  }
  run().catch(error =>
    console.warn('Failed to clean up split side panel after unsplit:', error)
  )
})

// Trigger path② (spec §3.2): right-click the toolbar icon -> menu item ->
// open the current tab's own Side Panel (ADR-050). Independent of the
// left-click default_popup behavior (trigger path①), so it can't interfere
// with login/logout. Not async: open() has to run inside the menu click's
// user gesture, before any await. ADR-089: also open the Split View partner.
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'enx-open-sentence-panel') return
  if (tab?.id === undefined) return

  openTabSidePanelForSplit(tab.id, tab.splitViewId).catch(error =>
    console.error('Failed to open side panel from context menu:', error)
  )
})

// ADR-050: no window-wide Side Panel. The manifest declares no default_path;
// this also switches off any global panel an older version left registered,
// so Chrome's side panel menu can't open an ENX panel that belongs to no tab.
// Every panel is a tab-specific one, registered by openTabSidePanel().
chrome.sidePanel
  .setOptions({ enabled: false })
  .catch(error =>
    console.warn('Failed to disable the window-wide side panel:', error)
  )

// A tab's panel goes away with the tab; drop what it was showing too, so
// storage.session doesn't accumulate one entry per tab ever read in.
// ADR-090: also drop enx-panel-history:<tabId> under the same Web Lock the
// panel uses for list writes, so a queued transaction can't recreate the key.
export type ClearTabSidePanelSessionDeps = Partial<PanelHistoryStoreDeps> & {
  removePendingKeys?: (keys: string[]) => Promise<void>
}

type PendingSentenceQueue = {
  tail: Promise<void>
  closing: boolean
}

const pendingSentencePublications = new Map<number, PendingSentenceQueue>()

export async function clearTabSidePanelSession(
  tabId: number,
  deps: ClearTabSidePanelSessionDeps = {}
): Promise<void> {
  const { removePendingKeys, ...storeOverrides } = deps
  const removeKeys =
    removePendingKeys ??
    ((keys: string[]) => chrome.storage.session.remove(keys))

  const queue = pendingSentencePublications.get(tabId) ?? {
    tail: Promise.resolve(),
    closing: false,
  }
  if (queue.closing) return queue.tail

  // Stop reserved gestures from writing and wait for any in-flight write.
  queue.closing = true
  queue.tail = queue.tail.catch(() => {}).then(async () => {
    await removeKeys([pendingSentenceKey(tabId), latestPageWordKey(tabId)])
    const store = createPanelHistoryStore(chromePanelHistoryDeps(storeOverrides))
    await store.removeForTab(tabId)
  })
  pendingSentencePublications.set(tabId, queue)
  try {
    await queue.tail
  } finally {
    pendingSentencePublications.delete(tabId)
  }
}

chrome.tabs.onRemoved.addListener(tabId => {
  learningModeActivation.invalidateTab(tabId)
  if (readingPositionsEnabled()) {
    void readingPositionHandoff.clearTab(tabId).catch(() => {})
  }
  clearTabSidePanelSession(tabId).catch(error =>
    console.warn('Failed to clear side panel state for closed tab:', error)
  )
})

// ADR-089: when a tab leaves (or the worker has no former partner after a
// restart), disable stale mirror registrations on the other side / window.
chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  if (removeInfo.isWindowClosing) return
  const formerPartner = removeTabSplitMembership(tabId)
  const run = async () => {
    // Prefer the cached partner; always also scan the window so a worker
    // restart (empty cache) still finds a stale mirror (ADR-089 Decision 4).
    const windowTabs = await chrome.tabs.query({
      windowId: removeInfo.windowId,
    })
    const fromWindow = (Array.isArray(windowTabs) ? windowTabs : [])
      .map(tab => tab.id)
      .filter((id): id is number => id !== undefined)
    const candidates = [
      ...new Set(
        formerPartner !== undefined
          ? [formerPartner, ...fromWindow]
          : fromWindow
      ),
    ]
    await cleanupSplitPanelRegistrations(candidates)
  }
  run().catch(error =>
    console.warn('Failed to clean up split side panel after tab close:', error)
  )
})

// ADR-089 Decision 4: closing either side of a mirrored pair closes the other.
chrome.sidePanel.onClosed?.addListener(info => {
  handleSplitSidePanelClosed(info).catch(error =>
    console.warn('Failed to close split side panel partner:', error)
  )
})

// #230: Alt+C (or whatever the user bound) turns learning mode on or off on
// the current tab. The command grants activeTab, as opening the popup does.
// Returns the run so tests can await it; Chrome ignores the value.
chrome.commands.onCommand.addListener((command, tab) =>
  runLearningModeCommand(command, tab?.id, async tabId => {
    const target = await learningModeActivation.observeShortcut({
      tabId,
      windowId: tab?.windowId,
    })
    if (target) return { ...target, learningAccess: () => learningAccess.current() }
  })
    .then(() => undefined)
    .catch(error =>
      console.error('Failed to toggle learning mode from the shortcut:', error)
    )
)

// Handle extension icon clicks
chrome.action.onClicked.addListener(async tab => {
  console.log('ENX Extension icon clicked', tab)

  // Check if user is logged in (Clerk session synced from the website)
  if (!mayTurnOnLearningMode(await learningAccess.current())) {
    console.log('User not logged in, popup will handle this')
    return
  }

  // Toggle ENX functionality on current tab
  if (tab.id) {
    try {
      await chrome.tabs.sendMessage(
        tab.id,
        { action: 'enxRun' },
        { frameId: 0 }
      )
    } catch (error) {
      console.error('Error sending message to tab:', error)
    }
  }
})

// Handle messages from content scripts and popup. Only the type is logged:
// the bodies carry sentence text and page addresses, which stay out of logs.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const messageType = request?.type || request?.action
  console.log('Background received message:', messageType)

  // Trigger path③ (spec §3.2): chrome.sidePanel.open() only works inside the
  // user gesture that Chrome forwards with a content-script runtime.sendMessage,
  // and that gesture is spent by the first `await`. So fire open() here --
  // synchronously, before handleAsync()'s storage writes -- rather than inside
  // handleOpenSentencePanel. Its outcome is awaited later via this promise.
  const sentencePanelOpening =
    (request.type || request.action) === 'openSentencePanel'
      ? openSentencePanelForGesture(sender.tab?.id, sender.tab?.splitViewId)
      : undefined

  // Handle async responses
  const handleAsync = async () => {
    try {
      switch (request.type || request.action) {
        case 'refreshPopupPolicy':
          return await refreshPopupPolicy()
        case 'refreshThemePolicy':
          return await refreshThemePolicy()
        case 'setThemePreference':
          return await writeThemePreference(request.record)
        case 'getOneWord':
          return await handleGetOneWord(
            request.word,
            request.refresh === true,
            asExplanationLanguage(request.explanationLanguage)
          )

        // ADR-095: the content script asks which mode it reads in.
        case 'learningAccess': {
          const account = captureAuthenticatedAccount()
          const access = await learningAccess.current()
          const subject =
            access === 'signed-in' ? await account.subject() : null
          if (access === 'anonymous') {
            await chrome.storage.session
              .set({ [ANONYMOUS_READER_KEY]: true })
              ?.catch(error => {
                console.warn('[ENX] could not store the reader mark:', error)
              })
          }
          const positionSession = confirmedPositionSession?.owner === subject
            ? confirmedPositionSession?.binding
            : undefined
          return {
            access,
            ...(subject && account.current()
              ? {
                  subject,
                  ...((readingPositionsEnabled() || pinnedSentencesEnabled()) && positionSession
                    ? { positionSession } : {}),
                }
              : {}),
          }
        }

        // ADR-095 Decision 3: never cached, so every click is one request
        // the server can count against the device's daily limit.
        case 'getAnonymousEntry':
          if (!(await learningAccess.isAnonymous())) {
            return { outcome: 'switched-off' }
          }
          return await lookUpAnonymously(
            String(request.word ?? ''),
            {
              fetch: (input, init) => fetch(input, init),
              apiBaseUrl: config.apiBaseUrl,
              deviceId: anonymousDeviceId,
            },
            asExplanationLanguage(request.explanationLanguage)
          )

        case 'getPronunciationRecording': {
          const panelTabId = panelTabIdFromUrl(sender.url)
          const tabId =
            panelTabId ??
            sender.tab?.id ??
            (typeof request.tabId === 'number' ? request.tabId : undefined)
          return await pronunciationWorker.resolveRecording({
            word: String(request.word ?? ''),
            requestId: String(request.requestId ?? ''),
            tabId,
            fromSidePanel: panelTabId !== undefined,
          })
        }

        case 'cancelPronunciation': {
          const panelTabId = panelTabIdFromUrl(sender.url)
          const tabId =
            panelTabId ??
            sender.tab?.id ??
            (typeof request.tabId === 'number' ? request.tabId : undefined)
          return pronunciationWorker.cancelRecording({
            requestId:
              typeof request.requestId === 'string'
                ? request.requestId
                : undefined,
            tabId,
          })
        }

        case 'prefetchDefinitions':
          await ensureAssumedLanguage()
          await definitionPrefetcher.prefetch(
            Array.isArray(request.words) ? request.words : []
          )
          return { success: true }

        case 'panelAccountFreshness':
          return {
            sessionLost: accountSession.sessionLost(),
            accountGeneration: accountSession.generation(),
          } satisfies PanelAccountFreshness

        case 'openOptionsPage':
          await chrome.runtime.openOptionsPage()
          return { success: true }

        case 'accountSignedOut':
          await accountSignedOut()
          return { success: true }

        case 'getReviewWords':
          return await handleGetReviewWords()

        case 'GET_POPUP_SUMMARY':
          return await handleGetPopupSummary()

        case 'markKnown':
          return await handleMarkKnown(request.word, request.userId)

        case 'recordWordLookup':
          return await handleRecordWordLookup(request.wordId || '')

        case 'locateSentence': {
          const tabId = senderPanelTab(sender)
          const source = validatedSentenceSource(
            request.source,
            request.sentence
          )
          const { documentId, frameId } = request.source ?? {}
          const account = captureAuthenticatedAccount()
          if (
            tabId === undefined ||
            tabId !== request.source?.tabId ||
            !hasCapturedSentenceDocument(request.source) ||
            !source ||
            !ownsSentenceSource(source, await account.subject()) ||
            !account.current()
          )
            return { success: false }
          if (!(await canUseOwningPanel(tabId, sender)) || !account.current())
            return { success: false }
          try {
            const reply = await sendToTab(
              tabId,
              { action: 'locateSentence', source },
              { documentId, frameId }
            )
            return { success: account.current() && reply?.success === true }
          } catch {
            return { success: false }
          }
        }

        case 'openSentencePanel':
          return await handleOpenSentencePanel(
            sender,
            request.word || '',
            request.sentence || request.word || '',
            request.phrase || undefined,
            sentencePanelOpening,
            request.wordStates,
            asExplanationLanguage(request.explanationLanguage),
            request.source
          )

        case 'recordPageWordLookup':
          return await handleRecordPageWordLookup(
            sender.tab?.id,
            request.word || '',
            request.ecp,
            request.reread
          )

        // The side panel makes its word cards in this language (ADR-138).
        case 'getExplanationLanguage':
          await ensureAssumedLanguage()
          return {
            success: true,
            explanationLanguage: assumedExplanationLanguage,
          }

        case 'recordReadingPosition': {
          if (!readingPositionsEnabled()) return { ok: false, code: 'disabled' }
          const { owner, positionSession: binding } = request
          if (!owner || !binding) return { ok: false, code: 'signed-out' }
          const delivery = capturePositionDelivery(binding)
          // Queue receipt immediately so a concurrent page flush can wait for it.
          // Once admitted, the binding also survives same-session Clerk refreshes.
          let admitted = false
          return await readingPositions.record(
            {
              owner,
              positionSession: binding,
              subject: async () => {
                const subject = await delivery.subject()
                admitted = subject === owner
                return subject
              },
              current: () => admitted ? delivery.current() : delivery.receivedCurrent(),
            },
            request.bookKey,
            request.anchor
          )
        }

        case 'getSentencePinSession': {
          if (!pinnedSentencesEnabled() || senderPanelTab(sender) === undefined) return null
          // This read can be the observation that establishes the new login.
          // The POST still requires the caller's initiating binding.
          const owner = await signedInUserId()
          const session = confirmedPositionSession
          return owner && session?.owner === owner
            ? { owner, binding: session.binding }
            : null
        }

        case 'listSentencePinIds': {
          if (!pinnedSentencesEnabled() || !request.binding) return null
          const delivery = capturePositionDelivery(request.binding)
          const tabId = senderPanelTab(sender)
          if (tabId === undefined || !(await canUseOwningPanel(tabId, sender))) return null
          const owner = await delivery.subject()
          if (!owner) return null

          const current = delivery.current
          const result = await makeApiRequest(pinnedSentencesPath, {
            method: 'GET', cache: 'no-store',
          }, { current, gatewayRetry: false, privateRequest: { owner, route: 'pinned-sentences' } })
          const pins = result.data?.pins
          if (!current() || !result.success || result.status !== 200 || !Array.isArray(pins)) return null
          const ids = pins.map(pin => pin?.id)
          return ids.every(isServerPinId) ? ids : null
        }

        case 'pinSentence': {
          if (!pinnedSentencesEnabled()) return { ok: false, code: 'disabled' }
          const delivery = capturePositionDelivery(request.binding)
          const tabId = senderPanelTab(sender)
          const source = validatedSentenceSource(request.source, request.sentence)
          if (tabId === undefined || tabId !== request.source?.tabId ||
              !hasCapturedSentenceDocument(request.source) ||
              !source || !isServerPinId(request.requestId) ||
              !(await canUseOwningPanel(tabId, sender))) {
            return { ok: false, code: 'unavailable' }
          }
          const owner = await delivery.subject()
          if (!owner || owner !== source.owner) return { ok: false, code: 'signed-out' }
          // After admission the binding follows the login across a token refresh.
          // makeApiRequest waits for session sync before sending or applying a reply.
          const current = delivery.current
          const result = await makeApiRequest(pinnedSentencesPath, {
            method: 'POST',
            body: JSON.stringify({
              requestId: request.requestId,
              bookKey: source.bookKey,
              anchor: source.anchor,
            }),
          }, { current, gatewayRetry: false, privateRequest: { owner, route: 'pinned-sentences' } })
          if (!current() || result.fenced) return { ok: false, code: 'signed-out' }
          const id = result.data?.id
          if (!result.success || !isServerPinId(id)) {
            return { ok: false, code: result.status === 409 && result.code === 'pin-limit' ? 'pin-limit' : 'write-failed' }
          }
          const { binding, occurredAt } = request
          // The POST must replay the original capture. Only the position uses
          // the time of the pin, so the server can order it against lookups.
          const position = readingPositionsEnabled() && occurredAt !== undefined
            ? readingPositions.record({
                owner,
                positionSession: binding,
                current,
                subject: () => settledPositionSubject(binding),
              }, source.bookKey, { ...source.anchor, occurredAt }, 'immediate')
            : undefined
          const reader = source.readerExcerpt
          let excerpt: true | undefined
          if (reader && reader.binding === binding && await settledPositionSubject(binding) === owner) {
            const { documentId, frameId } = request.source
            const started = await sendToTab(tabId, {
              action: 'beginPinnedExcerpt', source: reader, key: request.requestId,
            }, { documentId, frameId }).catch(() => false)
            if (started === true && current()) excerpt = true
          }
          const written = await position
          if (written && (!current() || (!written.ok && written.code === 'signed-out'))) {
            return { ok: false, code: 'signed-out' }
          }
          return {
            ok: true, pinId: id,
            ...(excerpt && { excerpt }),
            ...(written?.ok === false && { positionFailed: true }),
          }
        }

        case 'pinnedExcerptResult': {
          if (!pinnedSentencesEnabled()) return null
          const { tabId, documentId, frameId, binding, key, retry } = request
          if (tabId !== senderPanelTab(sender) || !hasCapturedSentenceDocument(request) ||
              !isServerPinId(key)) return null
          if (!(await canUseOwningPanel(tabId, sender))) return null
          const owner = await settledPositionSubject(binding)
          if (!owner) return null
          const result = await sendToTab(tabId, {
            action: 'pinnedExcerptResult', key, binding, retry,
          }, { documentId, frameId }).catch(() => null)
          return result && await settledPositionSubject(binding) === owner ? result : null
        }

        case 'pinnedExcerptInvalidated':
          // Other extension pages receive the same notice directly.
          return { success: true }

        case 'openReadingPosition':
          if (!readingPositionsEnabled()) return { ok: false, code: 'disabled' }
          return await readingPositionHandoff.open(request.bookKey, request.owner, sender)

        case 'resumeReadingPosition':
          if (!readingPositionsEnabled()) return { ok: false, code: 'disabled' }
          return await readingPositionHandoff.resume(request.offer, sender)

        case 'clearReadingPositionHandoff':
          if (!readingPositionsEnabled()) return { ok: false, code: 'disabled' }
          await readingPositionHandoff.clearFailed(sender)
          return { ok: true }

        case 'flushReadingPositions': {
          if (!readingPositionsEnabled()) return { ok: false, code: 'disabled' }
          const binding = request.positionSession
          if (!binding) return { ok: false, code: 'signed-out' }
          const delivery = capturePositionDelivery(binding)
          const result = await readingPositions.flush(binding, async () => Boolean(await delivery.subject()))
          return delivery.current() ? result : { ok: false, code: 'signed-out' }
        }

        case 'reportReadingProgress':
          return await handleReportReadingProgress(request.delta)

        case 'submitPageReport':
          return await handleSubmitPageReport(request.pageReport)

        case 'submitFeedback':
          return await handleSubmitFeedback(request.feedback)

        case 'submitArticleChoice':
          return await handleSubmitArticleChoice(request.articleChoice)

        case 'savePage':
          return await handleSavePage(request.savedPage)

        case 'removeSavedPage':
          return await handleRemoveSavedPage(request.savedPageId)

        case 'translateSentence':
          return await handleTranslateSentence(
            request.sentence || '',
            asExplanationLanguage(request.explanationLanguage)
          )

        case 'translateWordInContext':
          return await handleTranslateWordInContext(
            request.sentence || '',
            request.word || '',
            request.dictionaryDefinition || '',
            request.dictionarySenses,
            request.lemmaNote,
            asExplanationLanguage(request.explanationLanguage)
          )

        case 'translateSentenceWithWords':
          return await handleTranslateSentenceWithWords(
            request.sentence || '',
            request.sentenceWords || [],
            asExplanationLanguage(request.explanationLanguage)
          )

        case 'validateSession':
          return await makeApiRequest('/api/me')

        // Server-side user preferences (ADR-044). The options page and, later,
        // the lookup overlay reach them through here because the session token
        // lives in this worker.
        // The AI word fallback's second request (ADR-045): define a word the
        // dictionaries lack. Sent only after a lookup missed.
        case 'defineWordWithAI':
          return await handleDefineWordWithAI(
            request.word,
            asExplanationLanguage(request.explanationLanguage)
          )

        case 'getPreferences':
          return await coordinatePreferences(undefined, request.fresh === true)

        case 'updatePreferences':
          return await handleUpdatePreferences(request.changes)

        case 'openWebSignIn':
          return await announceAuthorization(
            await authAdapter.openWebSignIn(handleOpenWebSignIn)
          )

        case 'getAuthSession':
          return await readAuthSession()

        case 'signOut':
          return authAdapter.signOut
            ? await announceAuthorization(
                await authAdapter.signOut(accountSignedOut)
              )
            : ({
                success: false,
                outcome: 'error',
                session: await readAuthSession(),
              } satisfies AuthorizationOutcome)

        case 'debugStorage': {
          // Debug command to check storage
          const storageData = await chrome.storage.local.get(null)
          console.log('All Chrome storage data:', storageData)
          return {
            success: true,
            storage: storageData,
            signedIn: await isSignedIn(),
          }
        }

        case 'getSwLog':
          // Post-mortem view of service-worker boots + auth failures
          // (swlog.ts ring buffer). Survives worker eviction.
          return { success: true, log: await readSwLog() }

        case 'shouldAutoEnable':
          return {
            success: true,
            autoEnable: await handleShouldAutoEnable(sender),
          }

        case 'learningModeStatus':
          return await handleLearningModeStatus(request.status, sender, request.targetLoss)

        case 'pinHintDismissed':
          await dismissPinHint()
          return { success: true }

        case 'SENTRY_ENVELOPE':
          await forwardSentryEnvelope(request.envelope)
          return { success: true }

        case 'learningModeActivation': {
          let popupDocumentId: string | undefined
          if (!sender.tab && sender.url === chrome.runtime.getURL('popup.html')) {
            popupDocumentId = sender.documentId
            if (!popupDocumentId) {
              // Toolbar popups can omit documentId from MessageSender. Use
              // Chrome's live popup identity when exactly one view matches.
              const contexts = await chrome.runtime.getContexts?.({ documentUrls: [sender.url] })
              const popups = contexts?.filter(context => context.contextType === 'POPUP')
              if (popups?.length === 1) popupDocumentId = popups[0].documentId
            }
          }
          return await learningModeActivation.handle(request, popupDocumentId)
        }

        case 'probeDocumentDiscovery':
        case 'injectExactDocument':
        case 'relayExactDocument':
          return await handleExactDocumentOperation(request, sender)

        case 'authorizeSelectedChild':
          return await authorizeSelectedChild(request.startup, sender, request.processing)

        case 'hello':
          return { success: true, message: 'Hello from ENX background!' }

        default:
          return {
            success: false,
            error: 'Unknown action: ' + (request.type || request.action),
          }
      }
    } catch (error) {
      if (messageType === 'listSentencePinIds') {
        swlog('pinned-sentences: list request failed')
        return null
      }
      if (messageType === 'pinSentence') {
        swlog('pinned-sentences: request failed')
        return { ok: false, code: 'write-failed' }
      }
      console.error('Error handling message:', error)
      errorReporter.report(error, 'auto.worker.onmessage')
      return { success: false, error: 'Internal error' }
    }
  }

  // Execute async handler and send response
  handleAsync().then(sendResponse)

  return true // Keep the message channel open for async response
})

// ADR-020: the popup opens the web sign-in tab through the service worker,
// not itself -- chrome.tabs.create steals focus and Chrome destroys the popup
// before it could record where to send the user back. The worker opens the
// tab, remembers the tab the user came from, and does the cleanup when the
// /extension/connected page reports the sign-in via `enx:signed-in`.
const SIGNIN_RETURN_STORAGE_KEY = 'enx-signin-return'
const SIGNIN_RETURN_TTL_MS = 10 * 60 * 1000

// Hold on /extension/connected for a beat before closing the sign-in tab and
// switching back, so the user actually reads "You're signed in" instead of it
// flashing past. Kept in sync with the countdown shown on that page
// (enx-ui /extension/connected). Zero under test so the suite doesn't wait.
const SIGNIN_RETURN_HOLD_MS = config.environment === 'test' ? 0 : 3000

const accountSignedOut = async () => {
  authenticationGeneration++
  resetAuthClient()
  resetAssumedExplanationLanguage()
  await accountSession.clear('signed-out')
  try {
    await workerDictionaryCache().clear()
  } catch {
    /* Best effort; no user data. */
  }
}

const readAuthSession = async (): Promise<AuthSessionView> =>
  (await authAdapter.sessionView?.()) ?? {
    isLoaded: false,
    isSignedIn: false,
    user: null,
    sessionId: null,
  }

const announceAuthorization = async (result: AuthorizationOutcome) => {
  if (result.session) {
    // Another operation may have settled while the account observation ran.
    // Publish the current confirmed view for listeners that did not initiate it.
    const session = await readAuthSession()
    if (session.isLoaded || session.observationFailed) {
      await Promise.resolve()
        .then(() =>
          chrome.runtime.sendMessage({
            action: 'authSessionUpdated',
            session,
          } satisfies AuthSessionUpdatedMessage)
        )
        .catch(() => {})
    }
  }
  return result
}

interface SignInReturn {
  originTabId: number
  originWindowId: number
  loginTabId: number
  createdAt: number
}

const handleOpenWebSignIn = async (): Promise<{ success: true }> => {
  const [origin] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  })

  const signInUrl =
    `${config.frontendBaseUrl}/sign-in?src=extension&redirect_url=` +
    encodeURIComponent('/extension/connected')
  const loginTab = await chrome.tabs.create({ url: signInUrl })

  if (
    origin?.id !== undefined &&
    origin.windowId !== undefined &&
    loginTab.id !== undefined
  ) {
    const record: SignInReturn = {
      originTabId: origin.id,
      originWindowId: origin.windowId,
      loginTabId: loginTab.id,
      createdAt: Date.now(),
    }
    await chrome.storage.session.set({ [SIGNIN_RETURN_STORAGE_KEY]: record })
  }

  return { success: true }
}

// ADR-020: /extension/connected reports a completed web sign-in. Close the
// sign-in tab we opened, switch focus back to the tab the user came from, and
// notify. Guarded three ways so a misfire can't close a tab the user is using:
//   1. the Clerk session must actually be live now;
//   2. close only the exact loginTabId we recorded (never sender.tab.id);
//   3. and only while that tab is still parked on /extension/connected.
const handleSignedInReturn = async (): Promise<{
  ok: boolean
  reason?: string
  returned?: boolean
}> => {
  if (!(await isSignedIn())) {
    return { ok: false, reason: 'signed-out' }
  }

  const stored = (await chrome.storage.session.get(SIGNIN_RETURN_STORAGE_KEY))[
    SIGNIN_RETURN_STORAGE_KEY
  ] as SignInReturn | undefined

  if (!stored || Date.now() - stored.createdAt > SIGNIN_RETURN_TTL_MS) {
    await chrome.storage.session.remove(SIGNIN_RETURN_STORAGE_KEY)
    return { ok: true, returned: false }
  }

  // Let the "You're signed in" page linger a moment before we yank the user
  // back -- otherwise the return trip is instant and they never see it.
  await sleep(SIGNIN_RETURN_HOLD_MS)

  try {
    const loginTab = await chrome.tabs.get(stored.loginTabId)
    const stillOnReturnPage = Boolean(
      loginTab.url?.startsWith(`${config.frontendBaseUrl}/extension/connected`)
    )
    if (stillOnReturnPage) {
      await chrome.tabs.remove(stored.loginTabId)
    }
  } catch {
    // Tab already gone -- nothing to close.
  }

  let backOnOrigin = false
  try {
    await chrome.tabs.update(stored.originTabId, { active: true })
    backOnOrigin = true
    await chrome.windows.update(stored.originWindowId, { focused: true })
  } catch {
    // The origin tab or window was closed while the user signed in.
  }

  // #526: isSignedIn() above has already awaited the accountChanged
  // broadcast, so nothing tears this enable down behind it.
  if (backOnOrigin) {
    await enableOnSignInReturn(stored.originTabId, {
      getStatus: getLearningModeStatusOnTab,
      enable: autoEnableOnSignInReturnOnTab,
    }).catch(error =>
      console.error('Failed to auto-enable the sign-in origin tab:', error)
    )
  }

  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: 'Signed in to Catglish',
      message: 'You can keep reading — Catglish is ready.',
    })
  } catch {
    // Notifications turned off by the user or the OS.
  }

  await chrome.storage.session.remove(SIGNIN_RETURN_STORAGE_KEY)
  return { ok: true, returned: true }
}

// ADR-019 / ADR-020 / ADR-087: the one web -> extension channel. Only enx-ui's own
// origins can reach it (also enforced by manifest `externally_connectable`,
// stamped from the same target config at build time), and the vocabulary is a
// fixed six-word list -- no message transits an internal content-script action.
const ENX_UI_ORIGINS = new Set(config.uiOrigins)

chrome.runtime.onMessageExternal.addListener(
  (message, sender, sendResponse) => {
    // Trust the browser-reported origin, never anything inside the message.
    if (!sender.origin || !ENX_UI_ORIGINS.has(sender.origin)) {
      return false
    }

    const type = (message as { type?: string } | null)?.type

    if (type === 'enx:ping') {
      sendResponse({ ok: true, version: chrome.runtime.getManifest().version })
      return false
    }

    // ADR-047 Decision 4: read-only, for /welcome's checklist. The
    // activation requirement follows the extension's learning access policy.
    if (type === 'enx:status') {
      void (async () => {
        // Answer even if Chrome can't say: the page reads a missing answer
        // as "not installed".
        const generation = sessionGeneration
        const capability = learningAccess.requiresSignInForLearningMode()
        const isOnToolbar = await chrome.action
          .getUserSettings()
          .then(settings => settings.isOnToolbar)
          .catch(() => false)
        let shortcut
        try {
          shortcut = learningModeShortcut(await chrome.commands.getAll())
        } catch {
          // Older or unavailable commands API must not suppress status.
        }
        const requiresSignInForLearningMode = await capability
        sendResponse({
          ok: true,
          version: chrome.runtime.getManifest().version,
          isOnToolbar,
          ...(requiresSignInForLearningMode !== undefined &&
          generation === sessionGeneration
            ? { requiresSignInForLearningMode }
            : {}),
          ...(shortcut ? { shortcut } : {}),
        })
      })()
      return true
    }

    if (type === 'enx:get-theme') {
      void readThemePreference().then(
        record => sendResponse({ ok: true, record }),
        () => sendResponse({ ok: false })
      )
      return true
    }

    if (type === 'enx:set-theme') {
      void writeThemePreference(message.record).then(reply =>
        sendResponse(
          reply.success ? { ok: true, record: reply.record } : { ok: false }
        )
      )
      return true
    }

    if (type === 'enx:enable-reader') {
      void (async () => {
        if (!mayTurnOnLearningMode(await learningAccess.current())) {
          sendResponse({ ok: false, reason: 'signed-out' })
          return
        }
        const tabId = sender.tab?.id
        try {
          await chrome.tabs.sendMessage(
            tabId!,
            { action: 'enxRun' },
            { frameId: 0 }
          )
          sendResponse({ ok: true })
        } catch (error) {
          // No content-script listener on this tab (stale extension build,
          // or the tab predates a matches-pattern change) -- surface it
          // instead of leaving the caller's callback waiting on nothing.
          sendResponse({
            ok: false,
            reason: 'no-content-script',
            message: error instanceof Error ? error.message : String(error),
          })
        }
      })()
      return true
    }

    if (type === 'enx:signed-in') {
      void (async () => {
        sendResponse(await handleSignedInReturn())
      })()
      return true
    }

    sendResponse({ ok: false, reason: 'unknown-type' })
    return false
  }
)

// Sign-in / sign-out now happen in the popup via Clerk's <SignIn/> and
// <SignOutButton/> (ADR-015); the service worker just reads the synced session.

// Handle get one word translation
// One click-to-lookup's +1 to the word's Query Count (ADR-059 Decision 3).
// Uses the default retry policy, so only a gateway 503 is replayed; the
// idempotent retry stays off: it is not idempotent, and a lost one only leaves
// the count one short. Every click uses its authoritative count (ADR-079 Decision 2).
const handleRecordWordLookup = async (wordId: string) => {
  if (!wordId) return { success: false, error: 'No word id provided' }
  const response = await makeApiRequest('/api/me/word-lookups', {
    method: 'POST',
    body: JSON.stringify({ wordId }),
  })
  if (!response.success) {
    swlog(`recordWordLookup ${wordId} failed: ${response.error}`, 'warn')
  }
  if (!response.success) return response
  const explanationLanguage = (
    response.data as { explanationLanguage?: unknown } | undefined
  )?.explanationLanguage
  noteAssumedLanguage(explanationLanguage)
  return {
    success: true,
    queryCount: response.data?.queryCount,
    known: response.data?.known,
    ...(typeof explanationLanguage === 'string'
      ? { explanationLanguage }
      : {}),
  }
}

let dictionaryCacheInstance:
  ReturnType<typeof createDictionaryCache> | undefined
let dictionaryCacheGeneration = 0
// ADR-140: which language cache reads and writes use until a
// preferences or entries answer says otherwise.
let assumedExplanationLanguage: ExplanationLanguage = 'zh-Hans'
let assumedLanguageReady: Promise<void> | undefined
let assumedLanguageCurrent: (() => boolean) | undefined
// Set when preferences or a response authoritatively notes the language, so a
// slow chrome.storage read started earlier cannot overwrite it with a stale
// cached copy.
let assumedLanguageAuthoritative = false

const resetAssumedExplanationLanguage = () => {
  assumedExplanationLanguage = 'zh-Hans'
  assumedLanguageReady = undefined
  assumedLanguageCurrent = undefined
  assumedLanguageAuthoritative = false
}

const noteAssumedLanguage = (value: unknown) => {
  const parsed = asExplanationLanguage(value)
  if (!parsed) return
  assumedExplanationLanguage = parsed
  assumedLanguageAuthoritative = true
  assumedLanguageCurrent = accountSession.capture()
  assumedLanguageReady ??= Promise.resolve()
}

const noteAssumedFromPreferences = (data: PreferencesData | null) => {
  assumedExplanationLanguage = languageFromPreferences(
    data?.explanationLanguage?.effective
  )
  assumedLanguageAuthoritative = true
  assumedLanguageCurrent = accountSession.capture()
  assumedLanguageReady ??= Promise.resolve()
}

const ensureAssumedLanguage = async () => {
  if (pendingSessionSync) await getSyncedSession().catch(() => {})
  if (assumedLanguageCurrent && !assumedLanguageCurrent()) {
    resetAssumedExplanationLanguage()
  }
  return (assumedLanguageReady ??= (async () => {
    try {
      const account = captureAuthenticatedAccount()
      assumedLanguageCurrent = account.current
      const owner = await account.subject()
      const stored = await chrome.storage.local.get(PREFERENCES_CACHE_KEY)
      if (!account.current() || assumedLanguageAuthoritative) return
      const cached = preferencesForOwner(stored[PREFERENCES_CACHE_KEY], owner)
      if (cached) noteAssumedFromPreferences(cached)
    } catch {
      /* Keep the default. */
    }
  })())
}

const workerDictionaryCache = () =>
  (dictionaryCacheInstance ??= createDictionaryCache(
    openDictionaryCache(indexedDB),
    Date.now,
    error => swlog(`Dictionary cache write failed: ${String(error)}`, 'warn')
  ))

// ADR-079 Decision 4: only the transport fallback and the 401 token refresh
// may repeat a prefetch request; the click reads anything it missed.
const definitionPrefetcher = createDefinitionPrefetcher({
  cache: {
    peek: (word, language) => workerDictionaryCache().peek(word, language),
    put: (word, data, language) =>
      workerDictionaryCache().put(word, data, language),
  },
  language: () => assumedExplanationLanguage,
  send: (method, path, body) =>
    makeApiRequest(
      path,
      { method, body },
      { retry: false, gatewayRetry: false }
    ),
  generation: () => dictionaryCacheGeneration,
  noteLanguage: noteAssumedLanguage,
})

// `requestLanguage` is a page's visit language (ADR-129): it asks, caches and
// answers in that language and never becomes the assumed one.
const handleGetOneWord = async (
  word: string,
  refresh = false,
  requestLanguage?: ExplanationLanguage
) => {
  if (!word || word.trim() === '') {
    return { success: false, error: 'No word provided' }
  }

  await ensureAssumedLanguage()
  const language = requestLanguage ?? assumedExplanationLanguage
  const generation = dictionaryCacheGeneration
  try {
    const cache = workerDictionaryCache()
    if (refresh) await cache.delete(word, language)
    else {
      const entry = await cache.get(word, language)
      if (entry)
        return {
          success: true,
          ecp: {
            ...entry,
            Key: wordKey(word.trim()),
            ExplanationLanguage:
              entry.ExplanationLanguage ?? language,
          },
        }
    }
  } catch (error) {
    swlog(`Dictionary cache read failed: ${String(error)}`, 'warn')
  }
  // A read, so safe to replay (ADR-079 Decision 1): the click's one
  // recordWordLookup is what counts it.
  const response = await requestDictionaryEntries(
    [word.trim()],
    (method, path, body) =>
      makeApiRequest(path, { method, body }, { retry: true }),
    requestLanguage
  )

  if (response.success) {
    const ecp = definitionFromEntries(word.trim(), response.data)
    if (!ecp) {
      swlog(`getOneWord ${word.trim()}: no definition in the answer`, 'warn')
      return { success: false, error: 'Dictionary lookup failed' }
    }
    const responseLanguage = Array.isArray(response.data)
      ? (response.data[0] as { ExplanationLanguage?: unknown } | undefined)
          ?.ExplanationLanguage
      : undefined
    if (!requestLanguage && generation === dictionaryCacheGeneration) {
      noteAssumedLanguage(responseLanguage)
    }
    const storeAs = requestLanguage
      ? (asExplanationLanguage(responseLanguage) ?? requestLanguage)
      : storageLanguageForResponse(responseLanguage)
    if (generation === dictionaryCacheGeneration) {
      try {
        await workerDictionaryCache().put(word, ecp, storeAs)
      } catch (error) {
        swlog(`Dictionary cache write failed: ${String(error)}`, 'warn')
      }
    }
    return { success: true, ecp }
  } else {
    console.error('API request failed:', response.error)
  // Pass through the session flags, status, code (a 429 is the daily
  // quota or the request rate limit, told apart by code -- ADR-060) and
  // the upgrade flag
    return {
      success: false,
      error: response.error || 'Translation service error',
      ...sessionFlags(response),
      status: response.status,
      code: response.code,
      upgrade: response.upgrade,
    }
  }
}

// Popup stats card (ADR-052 Decision 3): stats and billing in parallel; each
// half succeeds or fails on its own. No chrome.storage cache (Decision 5).
export const handleGetPopupSummary = async (
  now: Date = new Date()
): Promise<PopupSummary> => {
  const date = localDate(now)
  const noRetry = { gatewayRetry: false as const }
  const [statsResult, billingResult] = await Promise.all([
    makeApiRequest(`/api/stats/overview?date=${date}`, { method: 'GET' }, noRetry),
    makeApiRequest('/api/billing/me', { method: 'GET' }, noRetry),
  ])

  let stats: PopupSummary['stats'] = null
  if (statsResult.success && statsResult.data) {
    const week = statsResult.data.week
    const vocab = statsResult.data.vocab
    if (week && vocab) {
      stats = {
        wordsReadThisWeek: Number(week.wordsRead) || 0,
        vocabTotal: Number(vocab.total) || 0,
        vocabMastered: Number(vocab.mastered) || 0,
      }
    }
  }

  let billing: BillingInputs | null = null
  if (billingResult.success && billingResult.data?.credits) {
    const credits = billingResult.data.credits
    const subscription = billingResult.data.subscription
    billing = {
      subscriptionBalance: Number(credits.subscriptionBalance) || 0,
      topupBalance: Number(credits.topupBalance) || 0,
      trialBalance: Number(credits.trialBalance) || 0,
      trialExpiresAt:
        credits.trialExpiresAt == null ? null : Number(credits.trialExpiresAt),
      betaBalance: Number(credits.betaBalance) || 0,
      betaExpiresAt:
        credits.betaExpiresAt == null ? null : Number(credits.betaExpiresAt),
      subscriptionStatus:
        typeof subscription?.status === 'string' ? subscription.status : 'none',
    }
    if (credits.lowBalanceThreshold !== undefined) {
      billing.lowBalanceThreshold = Number(credits.lowBalanceThreshold)
    }
  }

  return { stats, billing }
}

// The user's review list (ADR-069 Decision 1): a plain GET with no page text.
// The content script's lib/reviewList.ts retries it and checks its shape.
export const handleGetReviewWords = async () => {
  const response = await makeApiRequest('/api/me/review-words', {
    method: 'GET',
  })

  if (response.success) {
    return { success: true, reviewWords: response.data }
  } else {
    // Pass through the session flags, and what a 429 is and how long it asks
    // to wait (ADR-060): the retry in lib/reviewList.ts needs both
    return {
      success: false,
      error: response.error,
      ...sessionFlags(response),
      status: response.status,
      code: response.code,
      retryAfterMs: response.retryAfterMs,
    }
  }
}

// Handle mark word as known
const handleMarkKnown = async (word: string, userId: number) => {
  if (!word) {
    console.error('handleMarkKnown: Missing word', { word })
    return { success: false, error: 'Missing word' }
  }

  console.log('handleMarkKnown: Marking word as known', {
    word: word.trim(),
    userId,
  })

  // Check if we have a Clerk session (synced from the website).
  if (!(await isSignedIn())) {
    console.error('handleMarkKnown: no Clerk session')
    return {
      success: false,
      error: 'Session expired. Please click the extension icon to login again.',
      sessionExpired: true,
    }
  }

  // Idempotent (#133): a retry after a lost reply can't undo the mark.
  const response = await makeApiRequest(
    `/api/me/words/${encodeURIComponent(word.trim())}/known`,
    { method: 'PUT' },
    { retry: true }
  )

  console.log('handleMarkKnown: API response', response)
  console.log(
    'handleMarkKnown: API response data structure:',
    JSON.stringify(response.data, null, 2)
  )

  if (response.success) {
    console.log('handleMarkKnown: Word marked successfully')
    console.log(
      'handleMarkKnown: Returning ecp data:',
      response.data?.ecp || response.data
    )
    return {
      success: true,
      ecp: response.data?.ecp || response.data,
    }
  } else {
    console.error('handleMarkKnown: Failed to mark word', response.error)
    // Pass through the session flags
    return {
      success: false,
      error: response.error,
      ...sessionFlags(response),
    }
  }
}

// The language an AI answer was written in (ADR-103 Decision 4), kept with the
// stored result; absent from an older server.
const answeredIn = (data: { explanationLanguage?: unknown }) => ({
  explanationLanguage: asExplanationLanguage(data.explanationLanguage),
})

// Both sentence endpoints add `pairs` only with `sentenceSpanPairs` on.
const spanPairsIn = (data: { pairs?: unknown }) =>
  data.pairs === undefined ? {} : { pairs: asSpanPairs(data.pairs) }

// The sense list rides with a word only when there is one (ADR-103 Decision
// 2); the server falls back to the definition text otherwise.
const senseFields = (senses?: string[], lemmaNote?: string) =>
  senses && senses.length > 0
    ? { dictionarySenses: senses, ...(lemmaNote && { lemmaNote }) }
    : {}

// Handle whole-sentence AI translation for the Side Panel (spec §3.5/§3.7).
const handleTranslateSentence = async (
  sentence: string,
  explanationLanguage?: ExplanationLanguage
) => {
  if (!sentence || sentence.trim() === '') {
    return { success: false, error: 'No sentence provided' }
  }

  const response = await makeApiRequest('/api/translate/sentence', {
    method: 'POST',
    body: JSON.stringify({
      sentence: sentence.trim(),
      ...(explanationLanguage ? { explanationLanguage } : {}),
    }),
  })

  if (response.success && response.data?.chinese) {
    return {
      success: true,
      chinese: response.data.chinese as string,
      ...spanPairsIn(response.data),
      ...answeredIn(response.data),
    }
  }

  return {
    success: false,
    error: response.error || 'Translation service unavailable',
    ...sessionFlags(response),
    status: response.status,
  }
}

// The sentence plus every absorbed word card (ADR-023 Decision 9) in one AI
// round-trip. A word the model glossed blankly comes back with an empty
// `chinese`: SidePanel.tsx sends that one a standalone translateWordInContext.
const handleTranslateSentenceWithWords = async (
  sentence: string,
  words: SentenceWordRequest[],
  explanationLanguage?: ExplanationLanguage
) => {
  const requested = words.filter(w => w.word && w.word.trim() !== '')
  if (!sentence || sentence.trim() === '' || requested.length === 0) {
    return { success: false, error: 'sentence and words are required' }
  }

  const response = await makeApiRequest('/api/translate/sentence-with-words', {
    method: 'POST',
    body: JSON.stringify({
      sentence: sentence.trim(),
      ...(explanationLanguage ? { explanationLanguage } : {}),
      words: requested.map(w => ({
        word: w.word.trim(),
        dictionaryDefinition: w.dictionaryDefinition || '',
        ...senseFields(w.dictionarySenses, w.lemmaNote),
      })),
      ...(explanationLanguage ? { explanationLanguage } : {}),
    }),
  })

  if (response.success && response.data?.chinese) {
    return {
      success: true,
      chinese: response.data.chinese as string,
      words: Array.isArray(response.data.words)
        ? (response.data.words as SentenceWordGloss[])
        : [],
      ...spanPairsIn(response.data),
      ...answeredIn(response.data),
    }
  }

  return {
    success: false,
    error: response.error || 'Translation service unavailable',
    ...sessionFlags(response),
    status: response.status,
  }
}

// Handle a single word's contextual translation for the Side Panel word-click
// flow (spec §3.7/§3.8): unlike getOneWord/ECDICT, this returns the word's
// meaning as used in the given sentence, not a generic dictionary gloss.
// dictionaryDefinition is that word's dictionary definition, looked up by the
// Side Panel BEFORE sending this message (dictionary-first): it's embedded
// in the AI prompt so the model can explain (`why`) a divergence instead of
// guessing blind. Empty when the word has no dictionary entry or the lookup
// failed -- still a valid request, `why` then comes back empty too.
const handleTranslateWordInContext = async (
  sentence: string,
  word: string,
  dictionaryDefinition: string,
  dictionarySenses?: string[],
  lemmaNote?: string,
  explanationLanguage?: ExplanationLanguage
) => {
  if (!sentence || sentence.trim() === '' || !word || word.trim() === '') {
    return { success: false, error: 'sentence and word are required' }
  }

  const response = await makeApiRequest('/api/translate/word-in-context', {
    method: 'POST',
    body: JSON.stringify({
      sentence: sentence.trim(),
      word: word.trim(),
      dictionaryDefinition,
      ...senseFields(dictionarySenses, lemmaNote),
      ...(explanationLanguage ? { explanationLanguage } : {}),
    }),
  })

  if (response.success && response.data?.chinese) {
    return {
      success: true,
      chinese: response.data.chinese as string,
      why: (response.data.why as string) || '',
      ...(typeof response.data.sense === 'number' && {
        sense: response.data.sense,
      }),
      ...(typeof response.data.synonym === 'string' &&
        response.data.synonym && { synonym: response.data.synonym }),
      ...answeredIn(response.data),
    }
  }

  return {
    success: false,
    error: response.error || 'Translation service unavailable',
    ...sessionFlags(response),
    status: response.status,
  }
}

// Best-effort chrome.sidePanel.open() for trigger path③, called synchronously
// from the onMessage listener so it runs inside the user gesture Chrome
// forwards with a content-script runtime.sendMessage -- any `await` before
// open() spends that gesture. Opens the sending tab's own panel (ADR-050).
// Resolves true if the panel opened (or was already open: open() on an open
// panel is a harmless no-op), false if the gesture didn't forward, so the
// caller can fall back to trigger paths①/② (toolbar icon popup button /
// right-click menu), which read the same persisted context.
const openSentencePanelForGesture = (
  tabId?: number,
  splitViewId?: number
): Promise<boolean> => {
  if (tabId === undefined) return Promise.resolve(false)
  return openTabSidePanelForSplit(tabId, splitViewId)
    .then(() => true)
    .catch(error => {
      console.warn(
        'openSentencePanelForGesture: sidePanel.open() failed (expected if the gesture did not forward):',
        error
      )
      return false
    })
}

// Handle "整句翻译" (trigger path③, spec §3.2/§3.3): persist the pending sentence
// context, then report whether openSentencePanelForGesture() (fired earlier by
// the onMessage listener) managed to open the panel.
//
// If the tab's Side Panel is *already* open we don't need a user gesture at
// all: SidePanel.tsx re-reads the tab's pending-sentence key on
// storage.onChanged and refreshes in place (spec §4.6). We detect that via
// chrome.runtime.getContexts (isTabSidePanelOpen) and report panelOpened:true
// so the caller suppresses the "click the toolbar icon" hint.
const handleOpenSentencePanel = async (
  sender: chrome.runtime.MessageSender,
  word: string,
  sentence: string,
  phrase?: string,
  panelOpening?: Promise<boolean>,
  wordStates?: Record<string, WordData>,
  explanationLanguage?: ExplanationLanguage,
  rawSource?: unknown
) => {
  const tabId = sender.tab?.id
  // A panel belongs to a tab (ADR-050); without one there's nowhere to show it.
  if (tabId === undefined) return { success: false, error: 'No sender tab' }

  const queue = pendingSentencePublications.get(tabId) ?? {
    tail: Promise.resolve(),
    closing: false,
  }
  if (queue.closing) return { success: false, error: 'Sender tab closed' }

  const source = phrase
    ? undefined
    : validatedSentenceSource(rawSource, sentence)
  const account = captureAuthenticatedAccount()
  const subject = source?.owner ? account.subject() : Promise.resolve(null)
  const context: PendingSentenceContext = {
    word,
    sentence,
    phrase,
    createdAt: Date.now(),
    eventId: crypto.randomUUID(),
    wordStates,
    ...(explanationLanguage ? { explanationLanguage } : {}),
  }
  // Reserve receipt order synchronously; authentication can run concurrently.
  const publication = queue.tail
    .catch(() => {})
    .then(async () => {
      const confirmed = await subject
      if (queue.closing) return
      if (
        source &&
        account.current() &&
        ownsSentenceSource(source, confirmed) &&
        hasCapturedSentenceDocument(sender)
      ) {
        const { documentId, frameId } = sender
        context.source = { ...source, tabId, documentId, frameId }
      }
      await chrome.storage.session.set({ [pendingSentenceKey(tabId)]: context })
    })
  queue.tail = publication
  pendingSentencePublications.set(tabId, queue)
  try {
    await publication
  } finally {
    if (queue.tail === publication) {
      pendingSentencePublications.delete(tabId)
    }
  }

  // The onMessage listener already fired sidePanel.open() inside the forwarded
  // gesture; await its outcome here. Fall back to a getContexts() probe in case
  // open() rejected but the panel is in fact already open -- SidePanel.tsx then
  // picks up the new context via storage.onChanged (spec §4.6) and no hint is
  // needed.
  let panelOpened = panelOpening ? await panelOpening : false
  if (!panelOpened) {
    panelOpened = await isTabSidePanelOpen(tabId)
  }

  return { success: true, panelOpened }
}

// Mirrors a page-level word popover lookup into the Side Panel's word list
// (ADR-006). Content scripts can't write chrome.storage.session directly
// (no access unless the background grants TRUSTED_AND_UNTRUSTED_CONTEXTS,
// which would also expose other session keys like the OAuth verifier to
// arbitrary web pages), so this proxies the write the same way
// handleOpenSentencePanel does for the pending-sentence key. Written under the
// sending tab's key (ADR-050), so only that tab's panel shows it. Overwrite
// only -- no history -- and deliberately never touches the pending-sentence
// key or calls chrome.sidePanel.open().
const handleRecordPageWordLookup = async (
  tabId: number | undefined,
  word: string,
  ecp?: WordData,
  reread?: boolean
) => {
  if (tabId === undefined) return { success: false, error: 'No sender tab' }
  if (!word || !ecp)
    return { success: false, error: 'Missing word or dictionary data' }

  const lookup: LatestPageWordLookup = {
    word,
    ecp,
    createdAt: Date.now(),
    eventId: crypto.randomUUID(),
    ...(reread && { reread: true }),
  }
  await chrome.storage.session.set({ [latestPageWordKey(tabId)]: lookup })

  return { success: true }
}

// L0 reading statistics (ADR-028). The content script owns the watermark and
// hands over only a delta; the background owns getting it to the server,
// because it is the only context with a Clerk token and the only one that
// outlives the page. Reports are queued, so this resolving does not mean the
// server has it -- and deliberately so: the reading UI must never wait on a
// statistics round trip.
const handleReportReadingProgress = async (delta?: StatsDelta) => {
  if (!delta) return { success: false, error: 'Missing delta' }
  if (!(await isSignedIn())) return { success: true, queued: false }

  await enqueueReport(delta, makeApiRequest)
  return { success: true, queued: true }
}

// A page the user confirmed they want reported (ADR-010 Decision 8), sent as
// a page_report feedback record (ADR-076). Unlike the stats queue this is NOT
// fire-and-forget: the popup shows the user whether it went through, and a
// report they clicked "send" on is not silently dropped.
const handleSubmitPageReport = async (report?: {
  url: string
  reason: string
  adapter: string
}) => {
  if (!report?.url) return { success: false, error: 'Missing report' }
  return await makeApiRequest('/api/feedback', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'page_report',
      url: report.url,
      context: {
        adapter: report.adapter,
        extVersion: chrome.runtime.getManifest().version,
      },
      details: { reason: report.reason },
    }),
  })
}

// The popup's "Send feedback" (ADR-076), sent as a text feedback record, and
// the popover's definition report (kind "definition", ADR-076 Decision 9),
// which may have empty text and carries its details. An
// empty URL means the user sends it without a page. The context is copied
// field by field, so nothing else the message carries reaches the server.
// A failure keeps the API's status and message: the popup shows a 400's or
// 429's message and its own fallback for anything else.
const handleSubmitFeedback = async (feedback?: FeedbackSubmission) => {
  const kind = feedback?.kind ?? 'text'
  if (!feedback || (kind === 'text' && !feedback.text))
    return { success: false, error: 'Missing feedback' }
  const { context } = feedback
  return await makeApiRequest('/api/feedback', {
    method: 'POST',
    body: JSON.stringify({
      kind,
      url: feedback.url ?? '',
      text: feedback.text ?? '',
      context: {
        appVersion: chrome.runtime.getManifest().version,
        browser:
          kind === 'definition'
            ? browserName(navigator as unknown as BrowserIdentity)
            : context?.browser,
        learningMode: context?.learningMode,
        adapter: context?.adapter,
        articleSource: context?.articleSource,
      },
      details: feedback.details ?? {},
    }),
  })
}

// A confirmed article choice the user agreed to share (ADR-073 decision 5),
// sent as an article_choice feedback record. Fields are copied one by one,
// so nothing else the message carries reaches the server.
const handleSubmitArticleChoice = async (choice?: ArticleChoiceReport) => {
  if (!choice?.url || !choice.selector)
    return { success: false, error: 'Missing article choice' }
  return await makeApiRequest('/api/feedback', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'article_choice',
      url: choice.url,
      context: {
        adapter: choice.adapter,
        extVersion: chrome.runtime.getManifest().version,
      },
      details: {
        selector: choice.selector,
        autoSource: choice.autoSource,
        autoSelector: choice.autoSelector,
        autoPlatform: choice.autoPlatform,
      },
    }),
  })
}

// A page the user chose to save (ADR-032). Like the page report it is not
// fire-and-forget: the popup shows the user whether it was saved, and shows
// the server's own message when it was not (limit reached, address too long).
// POST /api/dictionary/ai-word. The server validates the word, the user's
// entitlement and credit, and does the billing; this only refuses a message
// with no usable word so it never becomes a request.
const handleDefineWordWithAI = async (
  word: unknown,
  explanationLanguage?: ExplanationLanguage
) => {
  if (typeof word !== 'string' || word.trim() === '') {
    return { success: false, error: 'No word provided' }
  }
  return await makeApiRequest('/api/dictionary/ai-word', {
    method: 'POST',
    body: JSON.stringify({
      word: word.trim(),
      ...(explanationLanguage ? { explanationLanguage } : {}),
    }),
  })
}

// PUT /api/me/preferences with a partial change -- { key: true | false | null },
// null returning the key to its default. The server validates the keys and
// the user's entitlement; this only refuses a body that is not an object, so
// a malformed message never becomes a request.
const handleUpdatePreferences = async (changes: unknown) => {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    return { success: false, error: 'No preference changes were provided' }
  }
  return coordinatePreferences({ method: 'PUT', body: JSON.stringify(changes) })
}

// Reserve each operation at receipt, including its authentication scope.
// Only the last pending read can be shared: a queued write ends its boundary.
let preferenceTail: Promise<ApiRequestResult> = Promise.resolve({ success: false })
let pendingPreferencePublication: Promise<void> | undefined
let pendingPreferenceRead: { current: () => boolean; result: Promise<ApiRequestResult> } | undefined

const coordinatePreferences = (options?: RequestInit, fresh = false): Promise<ApiRequestResult> => {
  if (!options && !fresh && pendingPreferenceRead?.current()) return pendingPreferenceRead.result
  const account = captureAuthenticatedAccount()
  const session = getSyncedSession()
    .then(client => ({ owner: client.subject(), signedIn: client.hasSession() }))
    .catch(() => null)
  const changed = (): ApiRequestResult => accountSession.sessionLost()
    ? { success: false, sessionExpired: true, error: 'Not signed in' }
    : { success: false, error: ACCOUNT_CHANGED_MESSAGE }
  const run = async (): Promise<ApiRequestResult> => {
    const client = await session
    if (!account.current()) return changed()
    if (!client) return { success: false, error: SIGN_IN_SERVICE_UNREACHABLE_MESSAGE }
    const owner = client.owner
    if (!owner || !client.signedIn) {
      return { success: false, sessionExpired: true, error: 'Not signed in' }
    }
    const response = await makeApiRequest('/api/me/preferences', options, {
      current: account.current,
    })
    if (!response.success) return response
    if (!account.current()) return changed()
    if (isPreferences(response.data)) {
      pendingPreferencePublication = (async () => {
        await publishPreferences(owner, response.data)
        if (!account.current()) await chrome.storage.local.remove(PREFERENCES_CACHE_KEY)
      })()
      try {
        await pendingPreferencePublication
      } finally {
        pendingPreferencePublication = undefined
      }
      if (!account.current()) return changed()
      noteAssumedFromPreferences(response.data)
    }
    return response
  }
  const result = preferenceTail.then(run, run)
  preferenceTail = result
  const read = options ? undefined : { current: account.current, result }
  pendingPreferenceRead = read
  void result.finally(() => {
    if (pendingPreferenceRead === read) pendingPreferenceRead = undefined
  }).catch(() => {})
  return result
}

const handleSavePage = async (page?: { url: string; title: string }) => {
  if (!page?.url) return { success: false, error: 'Missing page' }
  return await makeApiRequest('/api/saved-pages', {
    method: 'POST',
    body: JSON.stringify({ url: page.url, title: page.title }),
  })
}

const handleRemoveSavedPage = async (id?: string) => {
  if (!id) return { success: false, error: 'Missing saved page' }
  return await makeApiRequest(`/api/saved-pages/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

// Handle service worker errors
self.addEventListener('error', event => {
  console.error('ENX Service worker error:', event.error)
  errorReporter.report(event.error, 'auto.browser.onerror')
})

// Handle unhandled promise rejections
self.addEventListener('unhandledrejection', event => {
  console.error('ENX Unhandled promise rejection:', event.reason)
  errorReporter.report(event.reason, 'auto.browser.unhandledrejection')
})

const scanAutoEnableDocuments = watchAutoEnableDocuments(reconcileAutoEnable)
// ADR-089 Decision 3: build the partner cache as soon as the worker starts
// so gesture handlers can read it synchronously.
void startSplitPartnerCache(() => chrome.tabs.query({}))

void startAutoEnableDiscovery()

// Initialize background script
const initialize = async () => {
  await getAuthClient()
  // A worker wake-up is the only reliable moment to retry reports stranded
  // by the eviction that ended the previous instance. Fire-and-forget: a
  // failed drain must not hold up the worker the reading path depends on.
  if (await isSignedIn()) {
    void flushQueue(makeApiRequest)
  }
  console.log('ENX Background script initialization complete')
}

initialize()
