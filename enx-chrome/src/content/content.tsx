// ENX Content Script for word identification and translation
// Note: Sentry initialization is skipped to avoid import issues in content script context

import {
  createLocalSentenceLocate,
  SENTENCE_CLEAR_EVENTS,
} from './localSentenceLocate'
import { grantBootstrapIntent } from '@/lib/grantBootstrap'
import { createLearningModeOwner } from '@/lib/learningModeOwner'
import { createPageArticleChoice } from './articleChoice'
import { loadReadability } from './loadReadability'
import { resolveLookupArea } from '@/lib/lookupArea'
import { selectSingleReadableFrame } from '@/lib/documentDiscovery'
import { createAccountScope } from '@/lib/accountSession'

import type { ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { startContentErrorReporting } from '@/lib/contentErrorReporting'
import { Provider } from 'jotai'
import { autoUpdate } from '@floating-ui/dom'
import { OVERLAY_EDGE_PADDING, positionAnchoredOverlay } from '@/lib/overlayPositioning'
import { WordProcessor, lookupAreaFeatures } from '@/lib/wordProcessor'
import {
  createPaintWindow,
  isBlockDisplay,
  partitionBlocks,
  type PaintWindow,
} from '@/lib/paintWindow'
import { createOverlayController } from '@/lib/overlayController'
import {
  createLearningModeSession,
  type LearningModeSession,
} from '@/lib/learningModeSession'
import { createHighlightPreference } from '@/lib/highlightPreference'
import {
  foldCompoundHyphens,
  hostPageHighlightCss,
  pageToneFromComputedColor,
  sentenceWordStates,
  wordKey,
} from '@/lib/wordHighlight'
import {
  lookupAreaOptions,
  articleChoiceAvailable,
  resolveSiteAdapter,
  tomeshelfRestoresPosition,
  type SiteAdapter,
  type SiteOrigins,
} from '@/lib/siteAdapters'
import { readArticleText } from '@/lib/articleText'
import {
  captureSentenceHighlight,
  restoreSentenceHighlight,
} from '@/lib/sentenceHighlightRestoration'
import { watchTomeshelfRecognition } from './tomeshelfWatch'
import {
  intersectsPaintBox,
  isTomeshelfPaginated,
  watchTomeshelfPaintViewport,
} from './tomeshelfPaintViewport'
import {
  isSelectionLookupExcluded,
  MAX_SELECTION_CODE_POINTS,
  selectionLookupKind,
} from '@/lib/selectionLookup'
import {
  ENABLE_OK,
  EnableOutcome,
  failed,
  EnableFailedError,
  failureMessage,
} from '@/lib/enableOutcome'
import { createReviewList, type ReviewListLoad } from '@/lib/reviewList'
import { createPagePrefetch } from '@/lib/definitionPrefetch'
import { pageFeedbackContext } from '@/lib/feedback'
import {
  stampExtensionPresence,
  stampLearningMode,
  stampLookedUp,
} from '@/lib/extensionPresence'
import {
  runWithStatus,
  statusForOutcome,
  withoutErrorBadge,
  type LearningModeStatus,
} from '@/lib/learningModeStatus'
import { autoEnableOnSignInReturn, maybeAutoEnable } from './autoEnable'
import {
  createVisitLanguage,
  currentLanguageReply,
  setCurrentLanguageReply,
} from '@/lib/explanationLanguage'
import {
  phraseLookupMessage,
  sentenceTranslationMessage,
} from './openSentencePanelMessages'
import { createWordPopoverCallbacks } from '@/lib/wordPopoverCallbacks'
import { type RecordLookup } from '@/lib/queryCount'
import { nearestElement, referenceLineHeight } from '@/lib/rangeUtils'
import {
  createSpaRebuilder,
  shouldHandleTweetNavigate,
  waitForContentReady,
} from './spaRebuild'
import {
  matchesActivationEvidence,
  readActivationEvidence,
  sameActivationNavigation,
  type ActivationDocumentScope,
  type ActivationEvidence,
} from '@/lib/learningModeActivation'
import type { EnxRunMetadata, PageActionResponse } from '@/lib/enableLearningMode'
import { createInitialRunner } from './initialRun'
import {
  getArticleChoiceSharing,
  getWordHighlightEnabled,
  onWordHighlightEnabledChange,
} from '@/config/preferences'
import { createHoverSentenceSession } from './hoverSentenceSession'
import { mountSentenceTranslateButton } from './sentenceTranslateButton'
import type { WordData } from '../types'
import { fetchPreferences, watchCachedPreferences, type PreferencesResult } from '@/lib/serverPreferences'
import { contentScriptStore } from './contentAtoms'
import {
  endReading,
  noteWordInteraction,
  startArticle,
  stopReading,
} from './readingTracker'
import { listenForStandDown } from '@/lib/orphanStandDown'
import { extensionThemeDeps } from '@/lib/pageTheme'
import { watchTheme } from '@/lib/themeWatch'
import { createThemedMountPoints } from './themedMountPoints'
import {
  mayOpenAccountSidePanel,
  type LearningAccess,
} from '@/lib/learningAccess'
import { explanationLanguageSwitchEnabledAtom, sentencePanelHintAtom } from '@/store/atoms'
import { showAnonymousSentencePrompt } from '@/lib/anonymousLookup'
import {
  statusAfterSessionLoss,
  showSignedOut,
  type SessionLossCause,
} from '@/lib/signedOut'
import WordPopover from '@/components/WordPopover'
import { handleRemoteStopPronunciation } from '@/lib/chromePronunciation'
import PinHint from '@/components/PinHint'
import tailwindCss from '@/index.css?inline'
import { config } from '@/config/env'
import { pinnedSentencesEnabled } from '@/config/pinnedSentences'
import { createTomeshelfExcerpt } from './tomeshelfExcerpt'
import { readingPositionsEnabled } from '@/config/readingPositions'
import { countingTextByBlock } from '@/lib/articleLanguage'
import {
  decideLookupArea,
  decideReviewListResult,
  decideReadableText,
} from '@/lib/articleRunOutcome'
import { createReadingPositionRecorder } from '@/lib/readingPositionRecorder'
import { createReadingPositionResume } from '@/lib/readingPositionResume'
import ReadingPositionPrompt from '@/components/ReadingPositionPrompt'
import ReadingPositionNotice from '@/components/ReadingPositionNotice'
import { savedPageKey } from '@/lib/savedPagesStore'
import { sendToBackgroundFromPage } from '@/lib/messaging'
import type { SelectedStartup, TargetLossEvidence } from '@/lib/learningModeActivation'
import { selectedDocumentStartup } from './selectedDocumentStartup'
import {
  createContentMessageListener,
  type ContentMessageHandlers,
} from '@/lib/contentMessageRouter'
import type {
  ContentExchanges,
  ContentRequest,
  ContentResponseOf,
  CurrentExplanationLanguageChanged,
  ExplanationLanguageAuthorityChanged,
} from '@/lib/messageContract'

console.log('ENX Content script loaded')

// The sites this build adapts to: only the selected target's (#231).
const siteOrigins: SiteOrigins = {
  uiOrigins: config.uiOrigins,
  rssxOrigins: config.rssxOrigins,
}

// ADR-088: once tomeshelf is recognised, stick for this content script's life.
let tomeshelfSticky = false
// True after the user pressed Stop; late recognition must not re-auto-enable.
let userTurnedLearningModeOff = false
const learningModeOwner = createLearningModeOwner()
const activationScope = globalThis as typeof globalThis & ActivationDocumentScope
const newRunId = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
const activationOwnerId = newRunId()
activationScope.enxActivationOwner = () => ({
  id: activationOwnerId,
  generation: learningModeOwner.generation(),
})
let disconnectTomeshelfWatch = () => {}

const pageAdapter = () => {
  const adapter = resolveSiteAdapter(window.location, siteOrigins, {
    page: document,
    sticky: tomeshelfSticky ? 'tomeshelf' : undefined,
  })
  if (adapter.name === 'tomeshelf') tomeshelfSticky = true
  return adapter
}

// ADR-086: host-page ::highlight() palette follows the article text colour.
// The node last sampled for tone; prefers-color-scheme changes re-sample it.
let currentToneNode: Element | null = null

const applyHostPageHighlightTone = (node: Element) => {
  currentToneNode = node
  const tone = pageToneFromComputedColor(getComputedStyle(node).color)
  const style = document.head.querySelector('style[data-enx-highlight-styles]')
  if (style) style.textContent = hostPageHighlightCss(tone)
}

// Tailwind v4 declares its --tw-* variables with @property, and browsers ignore
// @property inside a shadow root. Unregistered, those variables resolve to the
// guaranteed-invalid value, which silently kills every utility built on them --
// shadow-*, ring-*, border, the filter/gradient families. The custom property
// registry is document-global, so registering them in the host document makes
// them apply inside our shadow roots too.
const TW_PROPERTY_STYLE_ID = 'enx-tw-property-registrations'

function ensureTailwindPropertyRegistrations() {
  if (document.getElementById(TW_PROPERTY_STYLE_ID)) return
  const rules = tailwindCss.match(/@property\s+--[\w-]+\s*\{[^}]*\}/g)
  if (!rules) return
  const style = document.createElement('style')
  style.id = TW_PROPERTY_STYLE_ID
  style.textContent = rules.join('\n')
  ;(document.head ?? document.documentElement).appendChild(style)
}

// ADR-019: let enx-ui detect the extension is installed (fallback to the
// externally_connectable ping). No-op on every other site.
stampExtensionPresence(
  document,
  window.location,
  config.uiOrigins,
  chrome.runtime.getManifest().version
)

// State management for content script
// The active learning-mode session (lib/learningModeSession.ts), if any: its
// resources live and die together. Everything else here lives as long as the
// content script.
let session: LearningModeSession | null = null
// The overlay slots and their teardown (lib/overlayController.ts), alive for
// the content script's lifetime.
const overlayController = createOverlayController<HTMLElement>()
// Word states keyed by wordKey: the review list plus every lookup since.
const wordCache: Record<string, WordData> = {}
// The language a 中 / EN switch chose for this page visit (ADR-129). Memory
// only, so it outlives runLearningMode's re-arm like wordCache and is gone
// with the document.
const visitLanguage = createVisitLanguage(explanationLanguage => {
  contentScriptStore.set(explanationLanguageSwitchEnabledAtom, visitLanguage.switchEnabled())
  notifyPanelLanguage({
    type: 'currentExplanationLanguageChanged',
    explanationLanguage,
    switchEnabled: visitLanguage.switchEnabled(),
  })
})

function notifyPanelLanguage(message: CurrentExplanationLanguageChanged | ExplanationLanguageAuthorityChanged) {
  try {
    void Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => {})
  } catch {
    // Orphaned content script: nobody to tell.
  }
}
// ADR-095: set by each run from the worker's answer; 'anonymous' only while
// the browser has never signed in.
let runAccess: LearningAccess = 'signed-in'

// #561: once this script is orphaned and a fresh one announces itself, it
// stops everything it does on the page (standDownOrphan, below), for good.
const standDown = listenForStandDown({
  target: document,
  runtimeId: () => chrome.runtime?.id,
  onStandDown: () => standDownOrphan(),
})

// ADR-069 Decision 1: the user's review list fills wordCache once per page;
// every rebuild, off/on and re-enable reuses a successful load.
const accountScope = createAccountScope()
let sourceOwner: string | undefined
let positionSession: string | undefined
const tomeshelfExcerpt = createTomeshelfExcerpt(document, captureId => {
  void sendToBackgroundFromPage({ type: 'pinnedExcerptInvalidated', captureId })
})
window.addEventListener('pagehide', tomeshelfExcerpt.clear)

const readLearningAccess = async (fallback: LearningAccess = 'signed-in'): Promise<LearningAccess> => {
  const current = accountScope.capture()
  const response = await sendToBackgroundFromPage({ type: 'learningAccess' })
  const access = 'access' in response ? response.access : undefined
  if (current()) {
    sourceOwner =
      access === 'signed-in' && 'subject' in response ? response.subject : undefined
    positionSession =
      sourceOwner && 'positionSession' in response ? response.positionSession : undefined
  }
  return access ?? fallback
}

const captureSentenceSource = (range: Range, sentence: string) => {
  const current = accountScope.capture()
  const owner = sourceOwner
  const source = owner && readingPositions.sentenceSource(range, sentence)
  if (!source || !current()) return undefined
  const readerExcerpt = pinnedSentencesEnabled() && positionSession
    ? tomeshelfExcerpt.capture(range, positionSession)
    : undefined
  return { ...source, owner, ...(readerExcerpt ? { readerExcerpt } : {}) }
}

const signedOutPreferences: PreferencesResult = {
  ok: false,
  reason: 'signed-out',
  error: 'Not signed in',
}
let confirmedLanguagePreferences = false
const stopWatchingLanguagePreferences = watchCachedPreferences(preferences => {
  if (confirmedLanguagePreferences && preferences) visitLanguage.applyPreferences(preferences)
})
let latestLanguageRead: Promise<PreferencesResult>
const refreshExplanationLanguagePreferences = (
  knownAccess?: LearningAccess
) => {
  const sameAccount = accountScope.capture()
  const read = async (): Promise<PreferencesResult> => {
    const access = knownAccess ?? (await readLearningAccess())
    if (!sameAccount() || access !== 'signed-in') return signedOutPreferences
    const result = await fetchPreferences(
      () => sameAccount() && latestLanguageRead === pending,
      sendToBackgroundFromPage
    )
    if (!sameAccount()) return signedOutPreferences
    if (latestLanguageRead !== pending) return latestLanguageRead
    if (result.ok) {
      confirmedLanguagePreferences = true
      visitLanguage.applyPreferences(result.data)
    } else if (result.reason === 'signed-out') {
      confirmedLanguagePreferences = false
    }
    return result
  }
  const pending: Promise<PreferencesResult> = Promise.resolve().then(read)
  latestLanguageRead = pending
  return pending
}

const clearAccountLanguage = () => {
  localSentenceLocate.invalidate()
  tomeshelfExcerpt.clear()
  accountScope.clear()
  readingResume.close()
  sourceOwner = undefined
  positionSession = undefined
  confirmedLanguagePreferences = false
  visitLanguage.clear()
  void readLearningAccess().catch(() => {})
}
const reviewList = createReviewList({
  send: () => sendToBackgroundFromPage({ type: 'getReviewWords' }),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  cache: wordCache,
  isStoodDown: () => standDown.isStoodDown(),
})

// ADR-079 Decision 4: the page's highlighted words go to the worker's
// dictionary cache ahead of a click. A re-enable keeps what this page sent.
const pagePrefetch = createPagePrefetch(words => {
  void sendToBackgroundFromPage({ type: 'prefetchDefinitions', words })
})

// ADR-081/082: the sentence of each lookup or translation becomes the book's
// reading position, through the background's one writer.
const readingPositions = createReadingPositionRecorder({
  send: message => sendToBackgroundFromPage(message),
  captureSession: () => {
    const owner = sourceOwner
    const binding = positionSession
    if (!owner || !binding) return undefined
    const sameAccount = accountScope.capture()
    return {
      owner,
      positionSession: binding,
      current: () => sameAccount() && positionSession === binding,
    }
  },
  refreshSession: () => { void readLearningAccess().catch(() => {}) },
  now: () => Date.now(),
  page: () => ({
    href: window.location.href,
    title: document.title,
    adapter: pageAdapter(),
  }),
  onRecorded: () => readingResume.recorded(),
  onNotSaved: code => readingResume.notSaved(code),
})

const recordReadingPosition = (range: Range) => {
  if (readingPositionsEnabled()) readingPositions.record(range)
}

// Undefined allows ordinary document-wide interactions. Null means an exact
// article is required and the range falls outside it.
const interactionRoot = (range: Range): Element | null | undefined => {
  if (!pageAdapter().exactArticleBounds) return undefined
  return session?.articleRoots.find(root =>
    root.contains(range.startContainer) && root.contains(range.endContainer)
  ) ?? null
}

const inferSentenceContext = (reference: Range, queryText: string) => {
  const root = interactionRoot(reference)
  return root === null ? null : WordProcessor.extractSentenceContext(reference, queryText, root)
}

const recordSentenceOf = (reference: Range, queryText: string) => {
  const sentence = inferSentenceContext(reference, queryText)
  if (sentence?.range) recordReadingPosition(sentence.range)
}

const flushReadingPositionsWhenHidden = () => {
  if (readingPositionsEnabled() && document.visibilityState === 'hidden')
    readingPositions.flush()
}
const flushReadingPositions = () => {
  if (readingPositionsEnabled()) readingPositions.flush()
}
document.addEventListener('visibilitychange', flushReadingPositionsWhenHidden)
window.addEventListener('pagehide', flushReadingPositions)

// Counts a popover lookup on the server, without waiting (lib/queryCount.ts).
const recordLookup: RecordLookup = wordId => {
  void sendToBackgroundFromPage({ type: 'recordWordLookup', wordId })
}

type OverlayElement = HTMLElement & {
  popover: string
  showPopover: () => void
  hidePopover: () => void
}

// ADR-117: the listeners exist from here on, before the highlight style tag
// is appended at the end of this file; every root below comes from it.
const contentErrorReporting = startContentErrorReporting()

// ADR-087: every shadow root's mount point carries the ENX theme class (a
// class cannot go on a shadow root itself). The resolved theme is cached from
// storage and the system scheme; a change retags every mount point still on
// the page. The watch is stopped on orphan stand-down.
const themedMountPoints = createThemedMountPoints(() => themeWatch.current())
const themeWatch = watchTheme(extensionThemeDeps(), themedMountPoints.retag)

// Content is rendered inside a shadow root so Tailwind classes can't leak
// into (or be overridden by) the host page's styles.
const mountShadowRoot = (host: HTMLElement, mountPointStyle = ''): Root => {
  ensureTailwindPropertyRegistrations()
  const shadowRoot = host.attachShadow({ mode: 'open' })
  const styleTag = document.createElement('style')
  styleTag.textContent = tailwindCss
  shadowRoot.appendChild(styleTag)

  const mountPoint = document.createElement('div')
  mountPoint.style.cssText = mountPointStyle
  themedMountPoints.track(mountPoint)
  shadowRoot.appendChild(mountPoint)
  return contentErrorReporting.createRoot(mountPoint)
}

// adr-046 Decision 6: "pin Catglish to your toolbar", in the top layer near
// the toolbar side of the viewport -- never inside the article.
const hidePinHint = () => overlayController.hidePinHint()

const showPinHint = () => overlayController.showPinHint(mountPinHint)

// Mounts the pin hint and returns its teardown.
const mountPinHint = (): (() => void) => {
  const overlay = document.createElement('div') as OverlayElement
  overlay.popover = 'manual'
  overlay.className = 'enx-pin-hint'
  overlay.style.cssText = `
    position: fixed;
    inset: 12px 12px auto auto;
    padding: 0;
    border: none;
    background: transparent;
    margin: 0;
  `
  const root = mountShadowRoot(overlay)
  const close = () => hidePinHint()
  root.render(
    <PinHint
      onClose={close}
      onDontShowAgain={() => {
        void sendToBackgroundFromPage({ type: 'pinHintDismissed' })
        close()
      }}
    />
  )
  document.body.appendChild(overlay)
  overlay.showPopover()
  return () => {
    root.unmount()
    overlay.hidePopover()
    overlay.remove()
  }
}

// ADR-081 Decision 3: the reading-position prompt and its notices, in the
// top layer's bottom-right corner, away from the pin hint at the top right.
const READING_POSITION_PROMPT = 'enx-reading-position-prompt'
const READING_POSITION_NOTICE = 'enx-reading-position-notice'

const cornerOverlays = new Map<
  string,
  { overlay: OverlayElement; root: Root }
>()

const hideCornerOverlay = (className: string) => {
  const shown = cornerOverlays.get(className)
  if (!shown) return
  cornerOverlays.delete(className)
  shown.root.unmount()
  shown.overlay.hidePopover()
  shown.overlay.remove()
}

const showCornerOverlay = (
  className: string,
  render: (close: () => void) => ReactNode
) => {
  hideCornerOverlay(className)
  const overlay = document.createElement('div') as OverlayElement
  overlay.popover = 'manual'
  overlay.className = className
  overlay.style.cssText = `
    position: fixed;
    inset: auto 12px 12px auto;
    padding: 0;
    border: none;
    background: transparent;
    margin: 0;
  `
  const root = mountShadowRoot(overlay)
  const close = () => {
    if (cornerOverlays.get(className)?.overlay === overlay) {
      hideCornerOverlay(className)
    }
  }
  root.render(render(close))
  document.body.appendChild(overlay)
  overlay.showPopover()
  cornerOverlays.set(className, { overlay, root })
}

// ADR-084: the sentence becomes the active sentence (ADR-025), which stays
// marked until the user next clicks or presses a key in the page.
const revealReadingPosition = (range: Range, highlight: boolean) => {
  nearestElement(range.startContainer)?.scrollIntoView({ block: 'center' })
  if (highlight) setActiveSentenceHighlight(range)
}

const readingResume = createReadingPositionResume({
  send: message => sendToBackgroundFromPage(message),
  view: {
    showPrompt: (preview, { jump, dismiss }, chapter) =>
      showCornerOverlay(READING_POSITION_PROMPT, () => (
        <ReadingPositionPrompt
          preview={preview}
          chapter={chapter}
          onJump={jump}
          onDismiss={dismiss}
        />
      )),
    hidePrompt: () => hideCornerOverlay(READING_POSITION_PROMPT),
    showNotice: (text, tone) =>
      showCornerOverlay(READING_POSITION_NOTICE, close => (
        <ReadingPositionNotice text={text} tone={tone} onClose={close} />
      )),
    reveal: revealReadingPosition,
  },
})

// Everything the reading position put on the page: prompt and notice. The
// jump's highlight is the active sentence, cleared with it by its callers.
const clearReadingPositionUi = () => {
  readingResume.close()
  hideCornerOverlay(READING_POSITION_NOTICE)
}

// adr-046: learning mode's state goes to the toolbar badge, via background.
// The last one is also kept so the popup can show it when it opens.
let currentStatus: LearningModeStatus = { status: 'off' }
const reportStatus = (status: LearningModeStatus, targetLoss?: TargetLossEvidence) => {
  const generation = learningModeOwner.generation()
  currentStatus = status
  stampLearningMode(document, window.location, config.uiOrigins, status)
  if (window.parent !== window) return
  void sendToBackgroundFromPage({ type: 'learningModeStatus', status, ...(targetLoss && { targetLoss }) }).then(
    response => {
      if (learningModeOwner.isCurrent(generation) && 'showPinHint' in response && response.showPinHint) {
        showPinHint()
      }
    }
  )
}

// Positions `overlay` against `reference` with Floating UI and keeps it there
// while it's open. The Range is wrapped as a Floating UI "virtual element":
// it supplies the geometry, and `contextElement` is what lets autoUpdate
// discover the scroll ancestors to watch -- without it a Range alone can't
// be tracked inside a nested scroll container (the X case). Returns the
// autoUpdate cleanup, which the caller MUST run on close or the
// scroll/resize listeners leak. `reference` geometry is the only thing this
// reads from the host page -- nothing is written into it (ADR-011 C3).
const attachOverlayPositioning = (
  overlay: OverlayElement,
  reference: Range
): (() => void) => {
  const contextEl = nearestElement(reference.startContainer)
  const virtualReference = {
    getBoundingClientRect: () => reference.getBoundingClientRect(),
    getClientRects: () => reference.getClientRects(),
    contextElement: contextEl ?? undefined,
  }

  const update = () => {
    void positionAnchoredOverlay(virtualReference, overlay, () =>
      referenceLineHeight(reference)
    )
  }

  return autoUpdate(virtualReference, overlay, update)
}

// Shared Shadow DOM + Floating UI overlay scaffold. Used by both the
// dictionary-lookup overlay (showWordPopover) and the drag-select translation
// hint overlay (showSelectionHint, ADR-007). Positions against the given Range
// and returns a React root ready to render into, a mount() to attach and
// show it, and a cleanup() that stops the autoUpdate tracker (must be called
// on close).
const createAnchoredOverlay = (
  reference: Range
): {
  overlay: OverlayElement
  root: Root
  mount: () => void
  cleanup: () => void
} => {
  const overlay = document.createElement('div') as OverlayElement
  overlay.popover = 'manual'
  overlay.className = 'enx-anchored-overlay'
  overlay.id = 'enx-anchored-overlay'
  overlay.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    min-width: min(400px, calc(100vw - ${2 * OVERLAY_EDGE_PADDING}px));
    max-width: min(480px, calc(100vw - ${2 * OVERLAY_EDGE_PADDING}px));
    max-height: 60vh;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    padding: 0;
    border: none;
    background: transparent;
    margin: 0;
  `

  // The flex chain (host -> mount point -> card) hands the host's max-height
  // down to the card, so when it must shrink only the card's body scrolls and
  // its header and buttons stay in view.
  const root = mountShadowRoot(
    overlay,
    'display: flex; flex-direction: column; min-height: 0;'
  )

  let stopPositioning: (() => void) | null = null
  const mount = () => {
    document.body.appendChild(overlay)
    overlay.showPopover()
    stopPositioning = attachOverlayPositioning(overlay, reference)
  }
  const cleanup = () => {
    stopPositioning?.()
    stopPositioning = null
  }

  return { overlay, root, mount, cleanup }
}

// Creates the anchored overlay and makes it the controller's current one,
// tearing the previous one down. The teardown is bound to this overlay: it
// unmounts its root, removes its element, drops its listeners and stops its
// positioning, once. `armListeners` wires the Escape / click-outside
// listeners after the overlay is mounted.
const openAnchoredOverlay = (reference: Range) => {
  const { overlay, root, mount, cleanup } = createAnchoredOverlay(reference)
  let removeListeners: (() => void) | null = null
  const handle = overlayController.showAnchored(overlay, () => {
    root.unmount()
    console.debug('[enx] root unmounted')
    overlay.remove()
    removeListeners?.()
    removeListeners = null
    cleanup()
  })
  const armListeners = () => {
    if (handle.isCurrent()) {
      removeListeners = setupOverlayEventHandlers(overlay, reference)
    }
  }
  return { overlay, root, mount, armListeners, isCurrent: handle.isCurrent }
}

// Create and show word overlay using the Popover API + Floating UI, positioned
// against `reference` -- a Range over the clicked word (or the drag-selection).
// The callback rules live in lib/wordPopoverCallbacks.ts; this creates and
// mounts the overlay and renders the popover.
// ADR-076: the page's half of a feedback context (the popup's "Send
// feedback" asks for it by message; the popover's "Report a problem" calls it).
const currentPageFeedbackContext = () =>
  articleChoice.ready.then(() =>
    pageFeedbackContext({
      learningMode: session !== null,
      adapter: pageAdapter().name,
      choice: articleChoice.current()?.source ?? 'automatic',
    })
  )

const showWordPopover = async (
  rawWord: string,
  reference: Range,
  word = foldCompoundHyphens(rawWord)
) => {
  if (word.trim() === '') return
  recordSentenceOf(reference, rawWord)
  console.log('Showing overlay for word:', word)

  // A newer word popover supersedes any pending hover-panel hint.
  hoverSession.invalidatePendingFeedback()

  // Replaces (and tears down) the existing overlay.
  const { overlay, root, mount, armListeners, isCurrent } =
    openAnchoredOverlay(reference)

  const callbacks = createWordPopoverCallbacks(word, {
    store: contentScriptStore,
    isCurrentOverlay: isCurrent,
    captureAccount: accountScope.capture,
    send: sendToBackgroundFromPage,
    wordCache,
    wordChanged,
    recordLookup,
    visitLanguage,
    access: () => runAccess,
    hidePopover: () => overlay.hidePopover(),
    closeOverlay: hideCurrentOverlay,
    sentenceContext: () => inferSentenceContext(reference, rawWord),
    sentenceSource: captureSentenceSource,
    // ADR-085: the clicked word gets its own, deeper mark inside the sentence.
    highlightSentence: range => setActiveSentenceHighlight(range, reference),
    stampLookedUp: () =>
      stampLookedUp(document, window.location, config.uiOrigins),
  })

  const adapter = pageAdapter()
  const welcomeArticle =
    adapter.name === 'reader' &&
    window.location.pathname === '/welcome' &&
    adapter.contentSelector
      ? document.querySelector(adapter.contentSelector)
      : null

  root.render(
    <Provider store={contentScriptStore}>
      <WordPopover
        word={word}
        onClose={() => overlay.hidePopover()}
        onMarkKnown={callbacks.markKnown}
        onOpenSentencePanel={callbacks.openSentencePanel}
        onAiLookup={callbacks.aiLookup}
        onSignIn={() => void sendToBackgroundFromPage({ action: 'openWebSignIn' })}
        onRetryUnverified={callbacks.retryUnverified}
        onExplanationLanguageChanged={callbacks.explanationLanguageChanged}
        anonymous={!callbacks.offersSaveControl}
        deferAnonymousInvitation={welcomeArticle?.contains(
          reference.commonAncestorContainer
        )}
        readLanguagePreferences={refreshExplanationLanguagePreferences}
        getPageContext={currentPageFeedbackContext}
      />
    </Provider>
  )

  // Show the loading state, add to DOM, show Popover, start position
  // tracking, then fetch the word.
  callbacks.showLoading()
  mount()
  armListeners()
  await callbacks.lookUp()
}

// Does (x, y) fall inside a Range's own rendered box(es)? Used in two places
// where "near the text" is not good enough: resolving a click to a word
// (caretPositionFromPoint/caretRangeFromPoint snap to the nearest character
// even when the click is far past the end of a line), and the overlay's
// click-outside guard.
const pointInRange = (range: Range, x: number, y: number): boolean => {
  const rects = range.getClientRects()
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true
  }
  return false
}

// Setup event handlers for Popover overlay; returns the function that removes
// the document listeners (the overlay's teardown in openAnchoredOverlay runs
// it, along with the positioning stop, on every close path).
const setupOverlayEventHandlers = (
  overlay: OverlayElement,
  reference: Range
): (() => void) => {
  // Report a close to the controller (close button / ESC / click-outside all
  // route through hidePopover(), which reliably fires 'toggle' -- confirmed
  // via the §4.3 spike). This does NOT fire when an overlay is torn down by
  // the controller's direct .remove() (e.g. switching to a new word while
  // this one is still open) -- the controller's teardown covers that path.
  const handleToggle = (e: Event) => {
    const toggleEvent = e as ToggleEvent
    if (toggleEvent.newState === 'closed') {
      overlayController.closed(overlay)
    }
  }
  overlay.addEventListener('toggle', handleToggle)

  // ESC key handler
  const handleKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      overlay.hidePopover()
    }
  }

  // Click outside handler (optional, Popover API can handle this). The "is
  // this a click on the word the overlay belongs to?" guard is a hit-test
  // against the reference Range's own rendered boxes, not `contains()` on its
  // containing element: a word's nearest element is usually the whole <p>, so
  // an element-level check treated every click inside that paragraph -- the
  // blank space after its last word very much included -- as a click on the
  // anchor, and the overlay only closed once the pointer left the paragraph
  // box entirely (i.e. out near the page margin).
  const handleClickOutside = (e: MouseEvent) => {
    const target = e.target as Node
    if (overlay.contains(target)) return
    if (pointInRange(reference, e.clientX, e.clientY)) return
    overlay.hidePopover()
  }

  document.addEventListener('keydown', handleKeydown)
  // Deferred a tick: the gesture that opened this overlay is often still
  // propagating (handleTextSelection runs off 'mouseup', and the browser
  // sends a trailing 'click' right after it). A listener added mid-dispatch
  // still receives that in-flight event, and its release point can sit just
  // outside the reference's boxes -- which would tear the overlay down in
  // the same gesture that created it.
  const armClickOutside = window.setTimeout(() => {
    document.addEventListener('click', handleClickOutside)
  }, 0)

  return () => {
    window.clearTimeout(armClickOutside)
    overlay.removeEventListener('toggle', handleToggle)
    document.removeEventListener('keydown', handleKeydown)
    document.removeEventListener('click', handleClickOutside)
  }
}

// Hide word overlay. Direct DOM removal does not reliably fire the popover's
// 'toggle' event (confirmed via the §4.3 spike); the controller's teardown
// unmounts and cleans up regardless.
const hideCurrentOverlay = () => overlayController.hideCurrent()

// The paint window (ADR-069 Decision 2) keeps underlines near the viewport.
// The block partition survives preference changes within the same document.
const PAINT_WINDOW_MARGIN = '100% 0px'
let articleBlocks = new Map<Element, { nodes: Text[]; text: string }>()
let tomeshelfArticle: Element | undefined
let refreshTomeshelfBlocks: (() => typeof articleBlocks) | undefined
let paintWindow: PaintWindow<Element, Text> | null = null
let stopPaintObservation: (() => void) | null = null
let stopSentenceResize: (() => void) | undefined

const stopSentenceResizeWatch = () => {
  stopSentenceResize?.()
  stopSentenceResize = undefined
}

const startSentenceResizeWatch = () => {
  stopSentenceResizeWatch()
  if (!paintWindow && tomeshelfArticle && refreshSentenceHighlight) {
    const refresh = refreshSentenceHighlight
    const stop = watchTomeshelfPaintViewport(
      tomeshelfArticle,
      () => {},
      undefined,
      () => refreshSentenceHighlight,
      true
    )
    if (refreshSentenceHighlight === refresh) stopSentenceResize = stop
    else stop()
  }
}

const isBlockElement = (element: Element) =>
  isBlockDisplay(getComputedStyle(element).display)

const buildArticleBlocks = (roots: Element[], textNodesByRoot: Text[][]) => {
  const blocks: typeof articleBlocks = new Map()
  roots.forEach((root, i) => {
    const texts = countingTextByBlock(root, isBlockElement)
    for (const [block, nodes] of partitionBlocks(
      textNodesByRoot[i].filter(node => /[a-zA-Z]/.test(node.data)),
      root,
      isBlockElement
    )) {
      blocks.set(block, { nodes, text: texts.get(block) ?? '' })
    }
  })
  return blocks
}

const stopPaintWindow = () => {
  paintWindow?.clear()
  stopPaintObservation?.()
  paintWindow = null
  stopPaintObservation = null
}

const makeWordRange = (
  node: Text,
  start: number,
  end: number,
  range = document.createRange()
) => {
  range.setStart(node, start)
  range.setEnd(node, end)
  return range
}

const startPaintWindow = () => {
  stopSentenceResizeWatch()
  stopPaintWindow()
  let blocks = articleBlocks
  if (blocks.size === 0 && !tomeshelfArticle) return
  const instance = createPaintWindow<Element, Text, Range>({
    blockText: block => blocks.get(block)?.text ?? '',
    textNodes: block => blocks.get(block)?.nodes ?? [],
    createRange: makeWordRange,
    registry: CSS.highlights,
    newRangeSet: () => new Highlight(),
    wordState: key => wordCache[key],
  })
  paintWindow = instance
  const observeBlocks = () => {
    let active = true
    // scrollMargin reaches nested scrollers. An additional rootMargin
    // would compound it at the document's scroller.
    const observer = new IntersectionObserver(
      entries => {
        if (!active) return
        for (const entry of entries) {
          if (entry.isIntersecting) instance.enter(entry.target)
          else instance.leave(entry.target)
        }
      },
      { rootMargin: '0px', scrollMargin: PAINT_WINDOW_MARGIN }
    )
    blocks.forEach((_nodes, block) => observer.observe(block))
    return () => {
      active = false
      observer.disconnect()
    }
  }
  if (!tomeshelfArticle) {
    stopPaintObservation = observeBlocks()
    return
  }

  const probe = document.createRange()
  let stopBlocks: (() => void) | undefined
  const stopViewport = watchTomeshelfPaintViewport(
    tomeshelfArticle,
    box => {
      if (!box) {
        if (!stopBlocks) {
          for (const block of blocks.keys()) instance.leave(block)
          stopBlocks = observeBlocks()
        }
        return
      }
      stopBlocks?.()
      stopBlocks = undefined
      const width = box.right - box.left
      const buffered = {
        ...box,
        left: box.left - width,
        right: box.right + width,
      }
      for (const block of blocks.keys()) {
        if (
          width <= 0 ||
          box.top >= box.bottom ||
          !intersectsPaintBox(block.getClientRects(), buffered)
        ) {
          instance.leave(block)
          continue
        }
        instance.enter(block, (node, start, end) =>
          intersectsPaintBox(
            makeWordRange(node, start, end, probe).getClientRects(),
            buffered
          )
        )
      }
    },
    () => {
      if (!refreshTomeshelfBlocks) return
      for (const block of blocks.keys()) instance.leave(block)
      blocks = articleBlocks = refreshTomeshelfBlocks()
    },
    () => refreshSentenceHighlight
  )
  stopPaintObservation = () => {
    stopViewport()
    stopBlocks?.()
  }
}

const dropArticleBlocks = () => {
  stopSentenceResizeWatch()
  stopPaintWindow()
  articleBlocks = new Map()
  tomeshelfArticle = undefined
  refreshTomeshelfBlocks = undefined
}

const highlightPreference = createHighlightPreference({
  read: getWordHighlightEnabled,
  paint: {
    start: startPaintWindow,
    stop: () => {
      stopPaintWindow()
      startSentenceResizeWatch()
    },
  },
})

// Called right after wordCache[wordKey(word)] changed.
const wordChanged = (word: string) => {
  paintWindow?.wordsChanged([word])
}

// ADR-025: marks the sentence a word click just opened the sentence panel
// for, so the user can find their place again after returning from the side
// panel. There's no timer -- the mark stays until the user actually does
// something in the page, which is the only moment it's known to have served
// its purpose. mousemove is deliberately not one of those events: the cursor
// is often already sitting over the article, so it would clear the mark
// before the user's eyes found it. Neither is scroll: scrolling a few lines is
// usually how the user goes looking for the mark on returning, and the
// highlight is a Range, so it moves with the text anyway.
let refreshSentenceHighlight: (() => void) | undefined
let locateNavigationGeneration = 0
let committingLocate = false
const localSentenceLocate = createLocalSentenceLocate({
  scope: () => ({
    document,
    navigationGeneration: locateNavigationGeneration,
    learningSession: standDown.isStoodDown() ? null : session,
    accountGeneration: accountScope.generation(),
    subject: sourceOwner ?? null,
    url: window.location.href,
  }),
  roots: () => session?.articleRoots ?? [],
  commitHighlight: range => {
    // A successful Locate is part of the same arrival-order queue.
    committingLocate = true
    try {
      setActiveSentenceHighlight(range)
    } finally {
      committingLocate = false
    }
  },
})
// Internal current-document operation; public routing is handled separately.
export const locateLocalSentence = localSentenceLocate.locate
const invalidateLocateDocument = () => {
  locateNavigationGeneration++
  localSentenceLocate.invalidate()
}
const onReadingPageHide = () => {
  invalidateLocateDocument()
  readingResume.close()
}
window.addEventListener('pagehide', onReadingPageHide)
const clearSentenceHighlight = () => {
  if (!committingLocate) localSentenceLocate.invalidate()
  overlayController.clearSentenceHighlight()
}
export const setActiveSentenceHighlight = (range: Range, clickedWord?: Range) => {
  clearSentenceHighlight()

  WordProcessor.setActiveSentenceHighlight(range, clickedWord)

  const mine = session
  if (mine && tomeshelfArticle && isTomeshelfPaginated(tomeshelfArticle)) {
    const saved = captureSentenceHighlight(
      readArticleText(mine.articleRoots),
      mine,
      range,
      clickedWord
    )
    const refresh = () => {
      if (refreshSentenceHighlight !== refresh || session !== mine) return
      const restored =
        saved &&
        restoreSentenceHighlight(
          readArticleText(mine.articleRoots),
          session,
          saved
        )
      if (!saved || !restored) {
        clear()
      } else if (restored !== saved.live) {
        WordProcessor.setActiveSentenceHighlight(
          restored.sentence,
          restored.word
        )
        saved.live = restored
      }
    }
    refreshSentenceHighlight = refresh
  }

  let registerListenersId = 0

  function clear() {
    if (!committingLocate) localSentenceLocate.invalidate()
    refreshSentenceHighlight = undefined
    stopSentenceResizeWatch()
    WordProcessor.clearActiveSentenceHighlight()
    for (const type of SENTENCE_CLEAR_EVENTS) {
      document.removeEventListener(type, clear, true)
    }
    window.clearTimeout(registerListenersId)
    overlayController.releaseSentenceHighlight(clear)
  }

  // Capture phase, so a page handler calling stopPropagation can't hide the
  // interaction from us. Deferred a tick, because this runs from the "整句翻译" button's own click
  // handler and that click is still bubbling toward `document` right now
  // (WordPopover never calls stopPropagation) -- registering synchronously
  // would let that same click clear the highlight it just set.
  registerListenersId = window.setTimeout(() => {
    for (const type of SENTENCE_CLEAR_EVENTS) {
      document.addEventListener(type, clear, true)
    }
  }, 0)

  overlayController.setSentenceHighlight(clear)
  startSentenceResizeWatch()
}

// Browser events enter the article-choice controller; its core rules live in lib/.
let choiceToken = learningModeOwner.generation()
let choiceSelected: typeof selectedSession
const discardChoiceSelection = () => {
  choiceSelected?.startup.stop()
  choiceSelected = undefined
}
const articleChoice = createPageArticleChoice({
  document,
  storage: chrome.storage.local,
  themeTrack: themedMountPoints.track,
  available: () =>
    window.parent === window &&
    !standDown.isStoodDown() &&
    articleChoiceAvailable(window.location, siteOrigins),
  mode: {
    isOn: () => session !== null || selectedSession?.ready === true,
    stop: () => {
      if (selectedSession?.ready) choiceSelected = selectedSession
      choiceToken = learningModeOwner.authorize()
      endReading()
    },
    enable: enableArticleChoice,
    resume: async () => {
      const retained = choiceSelected?.startup
      if (!retained) return enableArticleChoice()
      const valid = learningModeOwner.isCurrent(choiceToken) && retained.recheck().valid
      discardChoiceSelection()
      if (!valid) return
      const { startup, selection, resolve, target } = retained.binding()
      if (!target) return
      const token = choiceToken
      const metadata = captureRunAttempt(token, true)
      await startSelectedSession(
        token, { ...startup, generation: token }, selection, resolve,
        () => metadata().currentness === 'current', { retained: target }
      )
    },
    abandon: discardChoiceSelection,
  },
  share: {
    enabled: async () => (await getArticleChoiceSharing()) === true,
    adapter: () => pageAdapter(),
    send: articleChoice =>
      sendToBackgroundFromPage({ type: 'submitArticleChoice', articleChoice }),
  },
})

async function enableArticleChoice() {
  discardChoiceSelection()
  const outcome = await runLearningMode(reportStatus, choiceToken)
  if (!outcome.ok) throw new EnableFailedError(outcome.reason)
}

// Process article content and add word highlighting. `isCurrent` (SPA
// auto-rebuild, ADR-011 Decision 6) is checked at every await boundary so a
// run superseded by a newer tweet switch abandons instead of highlighting
// stale content. A script that stood down (#561), or a run whose learning
// mode was turned off meanwhile, abandons the same way.
const processArticleContent = async (opts: {
  session: LearningModeSession
  isCurrent?: () => boolean
  validateStartup?: () => Promise<boolean>
  requireSignedIn?: boolean
  onArticleFound?: () => void
  onReadingPositionOpened?: () => void
}): Promise<EnableOutcome> => {
  const isSpaRebuild = opts.isCurrent !== undefined
  const { session: mine } = opts
  const superseded = () =>
    standDown.isStoodDown() || (isSpaRebuild && !opts.isCurrent!()) ||
    (opts.validateStartup !== undefined && !mine.isActive())
  const stale = () => superseded() || !mine.isActive()

  // A user re-triggering enxRun on an already-processing page is a no-op; a
  // SPA rebuild for a newer tweet must NOT be blocked by an in-flight run
  // for the previous tweet -- that older run abandons at its next stale()
  // check, well before it paints anything. Neither is a run started after
  // learning mode was turned off and on: the older run is abandoning, and
  // this one shares its review-list load. The guard belongs to the session.
  if (mine.isProcessing() && !isSpaRebuild) {
    console.log('Already processing, skipping...')
    return ENABLE_OK
  }
  mine.setProcessing(true)

  try {
    console.log('Processing article content...')

    const adapter = pageAdapter()
    console.log(`Site adapter: ${adapter.name} (${adapter.contentVolatility})`)

    await articleChoice.ready
    if (stale()) return ENABLE_OK
    const choice = adapter.exactArticleBounds ? undefined : articleChoice.current()
    const lookupArea = choice?.node
      ? { nodes: [choice.node], source: 'article' as const }
      : await resolveLookupArea(lookupAreaOptions(adapter), {
          loadReadability,
        })
    if (stale()) return ENABLE_OK
    const articleNodes = lookupArea.nodes
    // ADR-086: pick the host-page palette from this run's article text colour
    // (or body when the list is empty / whole-page). A stale run never reaches
    // here. Don't use the article roots -- those exist only when clickLookup is on.
    // Skip when body was detached (jsdom edge cases); empty nodes still fail
    // below with no-article-node.
    const toneNode = articleNodes[0] ?? document.body
    if (toneNode) applyHostPageHighlightTone(toneNode)
    const features = lookupAreaFeatures(lookupArea)
    const lookupExclusions = adapter.lookupExcludedSelectors ?? []
    const areaStep = decideLookupArea({ nodeCount: articleNodes.length })
    if (!areaStep.proceed) {
      console.log('No article node found')
      return areaStep.outcome
    }

    console.log(`Article node(s) found: ${articleNodes.length}`, articleNodes)
    // adr-046: only now is there an article to prepare -- earlier failures
    // (home and list pages) never flash the "processing" badge.
    opts.onArticleFound?.()

    const textNodesByRoot = articleNodes.map(node =>
      WordProcessor.collectTextNodes(node, lookupExclusions)
    )
    const collectedTextNodes = textNodesByRoot.flat()
    const textStep = decideReadableText(collectedTextNodes.length)
    if (!textStep.proceed) {
      console.log('No lookup-eligible text found')
      return textStep.outcome
    }

    // Volatile (React-owned) content extracts from the same filtered text
    // nodes the highlighter uses, so the two can't drift apart (ADR-010
    // Decision 3), and the space-join stops a line-break-adjacent pair
    // ("...ENDGAME" + "Most...") reading as one token. Static article sites
    // keep cleanArticleText -- switching them is out of ADR-011's scope.
    const textContent =
      adapter.contentVolatility === 'static'
        ? articleNodes
            .map(node => WordProcessor.cleanArticleText(node))
            .join(' ')
        : collectedTextNodes.map(n => n.textContent || '').join(' ')
    const words = WordProcessor.extractWords(textContent)

    console.log(`Found ${words.length} words`)

    // The user's review list (ADR-069 Decision 1), shared by every run on
    // this page; no page text goes with it. Whether the run succeeds is the
    // request's own result, not whether wordCache happens to hold words.
    // ADR-095: a browser that never signed in reads with no review list,
    // reading position or reading session; clicks look words up anonymously.
    const sameAccount = accountScope.capture()
    const access = await readLearningAccess(opts.requireSignedIn ? 'signed-out' : undefined)
    if (superseded() || !sameAccount()) return ENABLE_OK
    if (opts.requireSignedIn && access !== 'signed-in') return failed('session-expired')
    runAccess = access
    const readingAnonymously = access === 'anonymous'
    const loaded: ReviewListLoad = readingAnonymously
      ? { ok: true }
      : await reviewList.load()
    if (!superseded() && sameAccount() && access === 'signed-in') {
      await refreshExplanationLanguagePreferences(access)
    }
    // Superseded while the list loaded (a newer tweet switch, learning mode
    // turned off on an SPA, or this orphan standing down): not a failure.
    if (superseded()) return ENABLE_OK
    if (!loaded.ok) console.log(`Review list not loaded: ${loaded.reason}`)
    const listStep = decideReviewListResult(loaded)
    if (!listStep.proceed) return listStep.outcome

    // Read the highlight preference before the last stale check so the paint
    // block below stays synchronous (ADR-011 Decision 3: word-data lookup
    // always runs; only the highlight paint is gated).
    await highlightPreference.load()
    if (opts.validateStartup && !(await opts.validateStartup())) return ENABLE_OK

    // Paint and article setup are synchronous with this guard, so a queued
    // navigation can't interleave before the resume request starts.
    if (stale()) return ENABLE_OK

    // Split the article into blocks on every run, whatever the review list
    // held, so a later first lookup can paint (ADR-069 Decision 2). The
    // window paints near the viewport without touching the article DOM.
    dropArticleBlocks()
    let painting = false
    if (features.highlights) {
      if (adapter.name === 'tomeshelf') {
        const readerArticle = document.getElementById('tomeshelf-content')
        if (
          readerArticle &&
          articleNodes.some(root => readerArticle.contains(root))
        ) {
          tomeshelfArticle = readerArticle
          refreshTomeshelfBlocks = () =>
            buildArticleBlocks(
              articleNodes,
              articleNodes.map(root =>
                WordProcessor.collectTextNodes(root, lookupExclusions)
              )
            )
        }
      }
      articleBlocks = buildArticleBlocks(articleNodes, textNodesByRoot)
      painting = highlightPreference.paintRun()
      if (!painting) {
        console.log('Word highlight preference is off; skipping paint')
      }
    }
    // Every highlighted word on the page, not just the paint window's.
    if (
      words.length > 0 &&
      painting &&
      listStep.prefetchAllowed &&
      !readingAnonymously
    ) {
      pagePrefetch.request(words, wordCache)
    }

    // Delegated click-to-lookup (ADR-011 Decision 2): one listener per
    // article root, replacing the per-word listeners. Bound even with no
    // highlights -- any English word is clickable.
    if (features.clickLookup) {
      mine.setArticleRoots(articleNodes, lookupExclusions)
    } else {
      mine.clearArticleRoots()
    }
    if (readingAnonymously) {
      endReading()
      console.log('✅ Article processing completed (anonymous)')
      return ENABLE_OK
    }
    readingPositions.setArticle(articleNodes)

    // L0 reading instrumentation (ADR-028): `words.length` is the
    // denominator of the only honest progress metric we have ("lookups per
    // 1,000 words"), counted locally; the words themselves are never sent.
    // Started after the paint so a failed run never reports a read article.
    // A whole page or an article without English tokens ends the previous
    // session and flushes what it earned. Neither starts a reading session.
    if (!features.readingStats || words.length === 0) {
      endReading()
    } else {
      startArticle(articleNodes, words.length, delta => {
        void sendToBackgroundFromPage({ type: 'reportReadingProgress', delta })
      })
    }

    if (readingPositionsEnabled() && sourceOwner) {
      const owner = sourceOwner
      const bookKey = readingPositions.bookKey()
      const sameAccount = accountScope.capture()
      const url = savedPageKey(window.location.href)
      const navigation = locateNavigationGeneration
      await readingResume.open(bookKey, articleNodes, {
        owner,
        current: () => !stale() && sameAccount() && sourceOwner === owner &&
          navigation === locateNavigationGeneration && url === savedPageKey(window.location.href) &&
          bookKey === readingPositions.bookKey() && readingPositions.hasArticle(articleNodes),
        prompt: !tomeshelfRestoresPosition(document),
      })
      opts.onReadingPositionOpened?.()
    }
    if (stale()) return ENABLE_OK

    console.log('✅ Article processing completed')
    return listStep.completion
  } catch (error) {
    console.error('Error processing article:', error)
    return failed('error')
  } finally {
    mine.setProcessing(false)
  }
}

// caretPositionFromPoint (Chrome 128+) with a fallback to the non-standard
// caretRangeFromPoint. Returns the text node + character offset under the
// pointer, or null.
const caretFromPoint = (
  x: number,
  y: number
): { node: Node; offset: number } | null => {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y)
    return pos ? { node: pos.offsetNode, offset: pos.offset } : null
  }
  const range = doc.caretRangeFromPoint?.(x, y)
  return range
    ? { node: range.startContainer, offset: range.startOffset }
    : null
}

// One click listener per article root: resolve the word under the pointer
// from its coordinates (no marker element needed) and open the overlay on it.
// Clicks inside links / code / buttons resolve to null and fall through.
const handleArticleClick = (event: Event) => {
  // A drag-selection leaves a non-collapsed window Selection in place when
  // the 'click' event fires right after mouseup -- a plain click collapses
  // any prior selection on mousedown, before this ever runs. Bail out here
  // so a multi-word drag-select doesn't also pop up a single-word lookup
  // for whatever word happened to be under the pointer at release (that word
  // is handled, if at all, via handleTextSelection/showSelectionTranslateButton
  // instead).
  const activeSelection = window.getSelection()
  if (
    activeSelection &&
    !activeSelection.isCollapsed &&
    activeSelection.toString().trim() !== ''
  ) {
    return
  }

  const { clientX, clientY } = event as MouseEvent
  const caret = caretFromPoint(clientX, clientY)
  if (!caret) return
  const target = WordProcessor.expandToWord(
    caret.node,
    caret.offset,
    session?.lookupExclusions ?? []
  )
  if (!target) return
  const { word, range: wordRange } = target
  if (interactionRoot(wordRange) === null) return
  if (!pointInRange(wordRange, clientX, clientY)) return
  event.preventDefault()
  event.stopPropagation()
  // Where in the article this click landed is the click half of the reading
  // watermark (ADR-028 Decision 2). Recorded before the popover opens, so a
  // failed lookup still counts as "the user read this far".
  noteWordInteraction(wordRange)
  showWordPopover(wordRange.toString(), wordRange, word)
}

// Hover sentence-translate button (ADR-068). Closures reach helpers declared
// below; nothing here runs until learning mode binds article roots.
const hoverSession = createHoverSentenceSession({
  caretFromPoint: (x, y) => caretFromPoint(x, y),
  pointInRange: (range, x, y) => pointInRange(range, x, y),
  getLookupExclusions: () => session?.lookupExclusions ?? [],
  getArticleRoots: () => session?.articleRoots ?? [],
  constrainSentenceToArticle: () => pageAdapter().exactArticleBounds === true,
  getWordCache: () => wordCache,
  recordReadingPosition,
  setActiveSentenceHighlight: range => setActiveSentenceHighlight(range),
  showSelectionHint: (hint, reference) => showSelectionHint(hint, reference),
  sendOpenSentencePanel: ({ sentence, wordStates, range }) =>
    sendToBackgroundFromPage(
      sentenceTranslationMessage(
        sentence,
        wordStates,
        visitLanguage.get(),
        captureSentenceSource(range, sentence)
      )
    ),
  // ADR-095: hover sentence translation needs an account.
  mayOpenSidePanel: () => mayOpenAccountSidePanel(runAccess),
  showSignInInstead: range => showAnonymousSignInOverlay(range),
  isCurrentArticle: () => session !== null && !standDown.isStoodDown(),
  captureAccount: () => accountScope.capture(),
  mountShadowRoot: host => mountShadowRoot(host),
  now: () => Date.now(),
})

const hoverMouseMove = (event: Event) => {
  hoverSession.onArticleMouseMove(event as MouseEvent)
}

const hoverMouseLeave = () => {
  hoverSession.onArticleMouseLeave()
}

// Shows a lightweight overlay carrying only the sentencePanelHint text, no
// dictionary UI (ADR-007 Decision §4). Used by the drag-select translation
// flow for the two cases where the user needs feedback: the selection was
// rejected for being too long, or chrome.sidePanel.open() couldn't be
// triggered and the panel needs to be opened manually.
const showSelectionHint = (hint: string, reference: Range) => {
  hoverSession.invalidatePendingFeedback()

  const { overlay, root, mount, armListeners } = openAnchoredOverlay(reference)

  contentScriptStore.set(sentencePanelHintAtom, hint)

  root.render(
    <Provider store={contentScriptStore}>
      <WordPopover
        word=""
        variant="hint"
        onClose={() => overlay.hidePopover()}
        onMarkKnown={() => {}}
        onOpenSentencePanel={() => {}}
      />
    </Provider>
  )

  mount()
  armListeners()
}

// ADR-095: sentence / phrase / hover triggers in anonymous mode show Sign in
// in the page's anchored overlay and send nothing.
const showAnonymousSignInOverlay = (reference: Range) => {
  hoverSession.invalidatePendingFeedback()

  const { overlay, root, mount, armListeners } = openAnchoredOverlay(reference)
  contentScriptStore.set(sentencePanelHintAtom, null)
  showAnonymousSentencePrompt(contentScriptStore)

  root.render(
    <Provider store={contentScriptStore}>
      <WordPopover
        word=""
        onClose={() => overlay.hidePopover()}
        onMarkKnown={() => {}}
        onOpenSentencePanel={() => {}}
        onSignIn={() => void sendToBackgroundFromPage({ action: 'openWebSignIn' })}
      />
    </Provider>
  )

  mount()
  armListeners()
}

// Drag-select translation (ADR-007): sends the selected text straight to
// the Side Panel via the same 'openSentencePanel' message the "🔤 整句翻译"
// button uses, skipping extractSentenceContext entirely -- the user's own
// selection boundary already is the translation boundary, unlike a single
// word click where the sentence has to be inferred from an anchor element.
// `word` is left blank: PendingSentenceContext.word isn't read anywhere in
// SidePanel.tsx, so there's nothing meaningful to put there for a selection
// that isn't anchored to one specific word.
const triggerSelectionTranslation = async (
  selectedText: string,
  reference: Range
) => {
  if (!mayOpenAccountSidePanel(runAccess)) {
    showAnonymousSignInOverlay(reference)
    return
  }
  recordReadingPosition(reference)
  try {
    const response = await sendToBackgroundFromPage(
      sentenceTranslationMessage(
        selectedText,
        sentenceWordStates(selectedText, wordCache),
        visitLanguage.get(),
        captureSentenceSource(reference, selectedText)
      )
    )

    if (response.success && !response.panelOpened) {
      showSelectionHint(
        'Saved. Click or right-click the Catglish toolbar icon to view the sentence translation.',
        reference
      )
    }
  } catch (error) {
    console.error('Error opening sentence panel for selection:', error)
    showSelectionHint(
      'Saved. Click or right-click the Catglish toolbar icon to view the sentence translation.',
      reference
    )
  }
}

// Phrase-in-context lookup (ADR-008): a 2-5 word selection inside a larger
// sentence. The selection's own start position is a precise enough marker to
// find the surrounding sentence -- no need to hunt for a highlighted-word
// element inside it (ADR-011 Decision 5, which replaced findPhraseAnchor:
// "a collapsed copy of the selection's start range").
const triggerPhraseContextLookup = async (
  selectedText: string,
  reference: Range
) => {
  if (!mayOpenAccountSidePanel(runAccess)) {
    showAnonymousSignInOverlay(reference)
    return
  }
  const anchor = reference.cloneRange()
  anchor.collapse(true)
  const sentenceContext = inferSentenceContext(anchor, selectedText)
  const sentence = sentenceContext?.sentence
  if (!sentence) {
    showSelectionHint(
      'Could not identify the sentence right now. Try selecting again.',
      reference
    )
    return
  }
  if (sentenceContext?.range) recordReadingPosition(sentenceContext.range)

  try {
    const response = await sendToBackgroundFromPage(
      phraseLookupMessage(selectedText, sentence, visitLanguage.get())
    )

    if (response.success && !response.panelOpened) {
      showSelectionHint(
        'Saved. Click or right-click the Catglish toolbar icon to view.',
        reference
      )
    }
  } catch (error) {
    console.error('Error opening phrase panel for selection:', error)
    showSelectionHint(
      'Saved. Click or right-click the Catglish toolbar icon to view.',
      reference
    )
  }
}

// Small floating "translate this" button anchored to the bottom-right corner
// of a multi-word drag-selection. Replaces the old behavior of firing a
// backend call straight off mouseup: that fired on every boundary tweak, and
// the native 'click' event that follows mouseup could separately resolve to
// the last word under the pointer and pop up a single-word lookup on top of
// the phrase/sentence result (the two-overlays bug). Now nothing is sent
// until the user deliberately clicks this icon.
const hideSelectionTranslateButton = () =>
  overlayController.hideSelectionButton()

// Global mousedown handler (enableEnx/disableEnx) that dismisses a
// still-showing button once a new selection gesture starts elsewhere on the
// page. Must ignore mousedown on the button's own overlay -- otherwise
// clicking the button itself fires this handler first (mousedown precedes
// click), tearing the button out of the DOM before its React onClick ever
// runs, so the click is silently swallowed and nothing gets sent to the
// Side Panel.
const handleGlobalMouseDown = (e: MouseEvent) => {
  const target = e.target as Node
  if (overlayController.selectionButtonElement()?.contains(target)) return
  // Hover button: skip page gesture handlers so its click still fires (ADR-068).
  if (hoverSession.onDocumentMouseDown(e)) return
  hideSelectionTranslateButton()
}

// Backstop for handleGlobalMouseDown: when focus returns to the page from
// another surface (e.g. the Side Panel), the click that refocuses the tab
// can be consumed by the browser for that focus handoff and never reach our
// 'mousedown' listener -- but it still runs the browser's native "clear the
// selection" behavior. Without this, the button is left showing until a
// second click. selectionchange fires regardless of what collapsed the
// selection, so it's a more reliable signal here than mousedown.
const handleSelectionChangeForButton = () => {
  if (!overlayController.selectionButtonElement()) return
  const selection = window.getSelection()
  if (
    !selection ||
    selection.isCollapsed ||
    !selection.toString().trim() ||
    interactionRoot(selection.getRangeAt(0)) === null
  ) {
    hideSelectionTranslateButton()
  }
}

// True when the user dragged the selection "backwards" (mouse ended before
// where it started, e.g. dragging right-to-left or bottom-to-top) -- a
// Range's start/end are always in document order regardless of drag
// direction, so this needs the Selection's anchor/focus (focus is where the
// mouse ended up) to tell forward from backward.
const isSelectionBackward = (selection: Selection): boolean => {
  if (!selection.anchorNode || !selection.focusNode) return false
  if (selection.anchorNode === selection.focusNode) {
    return selection.anchorOffset > selection.focusOffset
  }
  const position = selection.anchorNode.compareDocumentPosition(
    selection.focusNode
  )
  return (position & Node.DOCUMENT_POSITION_PRECEDING) !== 0
}

const showSelectionTranslateButton = (
  reference: Range,
  isBackward: boolean,
  onTrigger: () => void
) => {
  hoverSession.invalidatePendingFeedback()
  hideSelectionTranslateButton()

  // Shared mount with hover (ADR-068 Decision 1). Selection keeps its own
  // overlay slot and cleanup; backward drags still anchor at the start.
  const handle = mountSentenceTranslateButton({
    className: 'enx-selection-translate-button',
    title: 'Translate selection',
    ariaLabel: 'Translate selection',
    reference,
    anchor: isBackward ? 'start' : 'end',
    placement: isBackward ? 'top-start' : 'bottom-end',
    mountShadowRoot: host => mountShadowRoot(host),
    onTrigger: () => {
      hoverSession.invalidatePendingFeedback()
      hideSelectionTranslateButton()
      onTrigger()
    },
    onEscape: () => hideSelectionTranslateButton(),
  })
  overlayController.showSelectionButton(handle.overlay, handle.cleanup)
}

// ADR-007/ADR-008/ADR-152: sentence and phrase selections wait for an
// explicit button click. Single-word lookups open the dictionary immediately.
const handleTextSelection = (event: MouseEvent) => {
  // Clicking the translate button is itself a mousedown+mouseup+click on the
  // page: the mouseup this handler is bound to fires first, and the text
  // selection that produced the button is still non-empty at that point (a
  // button click doesn't clear it). Left unguarded, this handler would tear
  // the button down and immediately recreate it from that same selection --
  // right as it's about to run -- so the trailing 'click' lands on a button
  // node that was already replaced, and onTrigger never fires.
  const target = event.target as Node
  if (overlayController.selectionButtonElement()?.contains(target)) return
  if (hoverSession.containsOverlay(target)) return
  // Same for a click inside the word overlay (its speaker, Mark Known, ...):
  // when the overlay was opened from a selection (double-click, drag over one
  // word), that selection is still live, so this handler would re-run the
  // lookup (bumping the query count) and replace the overlay between mouseup
  // and click -- the button's onClick never runs, so the speaker stays silent.
  // Still clear hover pressed state; do not start a dwell from the control.
  if (overlayController.currentElement()?.contains(target)) {
    hoverSession.onDocumentMouseUp(event, false)
    return
  }

  hoverSession.onDocumentMouseUp(event)
  hideSelectionTranslateButton()

  const selection = window.getSelection()
  const selectedText = selection?.toString().trim()
  if (!selectedText || !selection || selection.rangeCount === 0) return
  if (
    isSelectionLookupExcluded(
      [target, selection.anchorNode],
      pageAdapter().lookupExcludedSelectors
    )
  ) {
    return
  }

  // Captured now: the selection can be cleared (by a later click) before an
  // async branch below gets to position its hint overlay against it.
  const selectionRange = selection.getRangeAt(0).cloneRange()
  if (interactionRoot(selectionRange) === null) return
  const isBackward = isSelectionBackward(selection)

  const kind = selectionLookupKind(selectedText)
  if (kind === 'too-long') {
    showSelectionHint(
      `Selection is too long. Narrow it down (at most ${MAX_SELECTION_CODE_POINTS} characters).`,
      selectionRange
    )
    return
  }

  if (kind === 'word') {
    showWordPopover(selectedText, selectionRange)
    return
  }

  const translate =
    kind === 'sentence' ? triggerSelectionTranslation : triggerPhraseContextLookup
  showSelectionTranslateButton(selectionRange, isBackward, () => {
    translate(selectedText, selectionRange)
  })
}

// --- SPA in-page navigation auto-rebuild (ADR-011 Decision 6) --------------
// isSupportedPage / waitForContentReady / shouldHandleTweetNavigate + the
// factory all live in ./spaRebuild; here we only wire the concrete deps.

// The initial run's readiness wait (./initialRun), for every adapter.
const initialRunner = createInitialRunner()

const isSpaPage = () =>
  pageAdapter().contentVolatility === 'spa' && !!window.navigation

const spaRebuilder = createSpaRebuilder({
  isPageSupported: url => {
    try {
      const loc = new URL(url)
      const adapter = resolveSiteAdapter(loc, siteOrigins, {
        sticky: tomeshelfSticky ? 'tomeshelf' : undefined,
      })
      return !adapter.pageSupport?.(loc)
    } catch {
      return false
    }
  },
  waitForContentReady: isCurrent =>
    waitForContentReady(pageAdapter().readySelector, isCurrent),
  teardown: () => {
    invalidateLocateDocument()
    initialRunner.cancel()
    pagePrefetch.reset()
    dropArticleBlocks()
    session?.clearArticleRoots()
    readingPositions.setArticle([])
    clearReadingPositionUi()
    clearSentenceHighlight() // ADR-084: the jump's highlight too
    hideCurrentOverlay()
    reportStatus({ status: 'off' })
  },
  // A rebuild belongs to the session that subscribed the rebuilder; a session
  // that has ended stopped it, so there is nothing to rebuild for.
  rebuild: isCurrent => {
    const mine = session
    if (!mine) return Promise.resolve()
    return runWithStatus(
      onArticleFound =>
        processArticleContent({ session: mine, isCurrent, onArticleFound }),
      reportStatus,
      isCurrent
    ).then(() => {})
  },
})

// Starts a learning-mode session. `report` gets this run's status reports;
// later SPA rebuilds always report through reportStatus.
const enableEnx = async (
  report: (status: LearningModeStatus) => void,
  onReadingPositionOpened: () => void,
  validateStartup?: () => Promise<boolean>,
  requireSignedIn?: boolean
): Promise<EnableOutcome> => {
  // Before anything paints: an orphan beside this script tears down now.
  standDown.announce()
  if (standDown.isStoodDown()) return ENABLE_OK
  if (session) {
    console.log('ENX already enabled')
    return ENABLE_OK
  }

  console.log('Enabling ENX functionality')
  // Published before the first await: only this session, still active after
  // the article-choice read, may attach anything.
  const mine = createLearningModeSession({
    document,
    matchMedia:
      typeof window.matchMedia === 'function'
        ? query => window.matchMedia(query)
        : undefined,
    // ADR-086: system colour-scheme flips can change a page that follows it;
    // re-sample the last tone node (or body before the first article run).
    onColorSchemeChange: () => {
      applyHostPageHighlightTone(currentToneNode ?? document.body)
    },
    // Mouseup for text selection, and mousedown to dismiss a still-showing
    // selection-translate button as soon as a new selection gesture starts
    // (ADR-007 Decision §3). Hover (ADR-068) shares these.
    documentListeners: [
      { type: 'mouseup', listener: handleTextSelection as EventListener },
      { type: 'mousedown', listener: handleGlobalMouseDown as EventListener },
      {
        type: 'selectionchange',
        listener: handleSelectionChangeForButton as EventListener,
      },
      {
        type: 'selectionchange',
        listener: hoverSession.onSelectionChange as EventListener,
      },
      { type: 'keydown', listener: hoverSession.onKeyDown as EventListener },
    ],
    rootListeners: [
      { type: 'click', listener: handleArticleClick as EventListener },
      { type: 'mousemove', listener: hoverMouseMove as EventListener },
      { type: 'mouseleave', listener: hoverMouseLeave as EventListener },
    ],
    hover: hoverSession,
    initialRunner,
    spaRebuilder,
    dropArticleBlocks,
  })
  session = mine
  await articleChoice.ready
  if (validateStartup && !(await validateStartup())) return ENABLE_OK
  if (standDown.isStoodDown() || !mine.isActive()) return ENABLE_OK

  // On a 'spa' site (X, RSSX), re-run automatically when the user switches
  // content in-page (ADR-011 Decision 6). Static sites reload + re-inject.
  // The initial processing run also rides the SPA generation counter so it
  // is abandoned if the user switches tweets before its backend call
  // returns (otherwise it could paint the old tweet after teardown).
  const isSpa = isSpaPage()
  const isCurrent = mine.attach(isSpa ? window.navigation : undefined)
  const isRunCurrent = () =>
    !standDown.isStoodDown() && mine.isActive() && (isCurrent?.() ?? true)
  // An adapter's content can render after document_end (the auto-enable
  // moment): wait for its readySelector first. Resolves at once without one.
  const outcome = await initialRunner.run({
    adapter: articleChoice.current()?.node ? {} : pageAdapter(),
    isCurrent: isRunCurrent,
    process: () =>
      runWithStatus(
        onArticleFound =>
          processArticleContent({
            session: mine,
            isCurrent,
            onArticleFound,
            onReadingPositionOpened,
            validateStartup,
            requireSignedIn,
          }),
        report,
        isRunCurrent
      ),
  })

  if (outcome.ok) {
    console.log('✅ ENX enabled successfully with article processing')
  } else {
    // An expected outcome (no article on this page, ...), already shown in
    // the popup / badge -- not an extension error, so not console.warn,
    // which chrome://extensions collects as one.
    console.log(`ENX enabled but article processing failed: ${outcome.reason}`)
  }

  return outcome
}

// Ends the active session, if any, through its one dispose(). True if there
// was one.
const endSession = (): boolean => {
  localSentenceLocate.invalidate()
  const ending = session
  session = null
  ending?.dispose()
  return ending !== null
}

// Disable ENX functionality. A lost session keeps the open word popover, to
// show the signed-out state in it (#236).
const disableEnx = ({ keepPopover = false } = {}) => {
  if (!endSession()) return

  console.log('Disabling ENX functionality')
  hideSelectionTranslateButton()
  if (!keepPopover) hideCurrentOverlay()

  // The highlights and the click listener went with the session (ADR-011
  // Decision 1): no element unwrapping, no reflow.
  clearSentenceHighlight() // ADR-025: also drops its click/timeout listeners
  readingPositions.setArticle([])
  clearReadingPositionUi()
  reportStatus({ status: 'off' })
}

// #561: an orphaned script, told a fresh one is taking over, removes every
// trace of itself whether learning mode was on or not. Synchronous, so it is
// done before the fresh script paints; processing still in flight sees
// standDown.isStoodDown() and abandons.
const standDownOrphan = () => {
  invalidateLocateDocument()
  attemptNavigation?.removeEventListener('navigate', advanceAttemptNavigation)
  window.removeEventListener('pagehide', onReadingPageHide)
  console.log('ENX: orphaned content script standing down')
  themeWatch.stop()
  stopWatchingLanguagePreferences()
  disconnectTomeshelfWatch()
  articleChoice.abandon()
  learningModeOwner.authorize()
  hidePinHint()
  hideSelectionTranslateButton()
  hideCurrentOverlay()
  clearSentenceHighlight()
  stopReading()
  readingPositions.setArticle([])
  clearReadingPositionUi()
  document.removeEventListener(
    'visibilitychange',
    flushReadingPositionsWhenHidden
  )
  window.removeEventListener('pagehide', flushReadingPositions)
}

// The enable path shared by the popup's enxRun and adr-039 auto-enable.
const runLearningMode = (
  report: (status: LearningModeStatus) => void = reportStatus,
  token = learningModeOwner.authorize(),
  validateStartup?: () => Promise<boolean>,
  requireSignedIn?: boolean
): Promise<EnableOutcome> => {
  // ADR-154: ordinary activation belongs to the top document.
  if (window.parent !== window && !validateStartup)
    return Promise.resolve(failed('unsupported-page'))
  // ADR-010 Decision 7 (G2): "enable once" becomes "re-arm". On an
  // already-enabled page (e.g. X after an in-page navigation swapped the
  // DOM), tear down and re-run instead of the old no-op early return.
  // wordCache and the loaded review list are content-script state and
  // survive, so the re-run does not ask the backend again.
  return learningModeOwner.start(token, {
    start: async () => {
      let outcome: EnableOutcome | undefined
      let readingPositionOpened = false
      try {
        outcome = await enableEnx(report, () => {
          readingPositionOpened = true
        }, validateStartup, requireSignedIn)
        return outcome
      } finally {
        if (
          readingPositionsEnabled() &&
          !outcome?.ok &&
          !readingPositionOpened &&
          learningModeOwner.isCurrent(token)
        ) {
          await sendToBackgroundFromPage({ type: 'clearReadingPositionHandoff' })
        }
      }
    },
    stop: disableEnx,
  })
}

// A superseded auto-enable must not roll back the run that replaced it.
const runAutoLearningMode = async (
  token: number,
  report: (status: LearningModeStatus) => void = reportStatus
): Promise<EnableOutcome> => {
  const run = runLearningMode(report, token)
  // The session this call started, captured in the same synchronous turn.
  const mine = session
  const isCurrentNavigation = isSpaPage()
    ? spaRebuilder.makeIsCurrent()
    : () => true
  const isCurrent = () =>
    !standDown.isStoodDown() &&
    mine !== null &&
    mine.isActive() &&
    isCurrentNavigation()
  try {
    const outcome = await run
    return isCurrent() ? outcome : ENABLE_OK
  } catch (error) {
    if (!isCurrent()) return ENABLE_OK
    throw error
  }
}

// ADR-010 Decision 1: an adapter can declare the current page out of scope.
const isPageSupported = () => !pageAdapter().pageSupport?.(window.location)

// Ordinary activation needs navigation currentness even before the session
// has attached its SPA listener, and after its processing has returned.
let attemptNavigation: typeof window.navigation
let attemptNavigationGeneration = 0
const advanceAttemptNavigation = (event: NavigateEvent) => {
  if (shouldHandleTweetNavigate(event)) attemptNavigationGeneration++
  if (savedPageKey(event.destination.url) !== savedPageKey(window.location.href)) readingResume.close()
}
let latestAttempt: {
  id: string
  activationId?: string
  isCurrent: () => boolean
} | undefined
const captureRunAttempt = (
  token: number,
  accepted: boolean,
  activation?: { id: string; approval: ActivationEvidence }
) => {
  if (accepted && !attemptNavigation && window.navigation) {
    attemptNavigation = window.navigation
    attemptNavigation.addEventListener('navigate', advanceAttemptNavigation)
  }
  const navigation = attemptNavigationGeneration
  const documentGeneration = locateNavigationGeneration
  const url = window.location.href.split('#', 1)[0]
  const id = newRunId()
  const isCurrent = () =>
    accepted &&
    latestAttempt?.id === id &&
    !standDown.isStoodDown() &&
    learningModeOwner.isCurrent(token) &&
    navigation === attemptNavigationGeneration &&
    documentGeneration === locateNavigationGeneration &&
    url === window.location.href.split('#', 1)[0] &&
    (!activation ||
      sameActivationNavigation(activation.approval, activationScope.enxActivationNavigation))
  if (accepted) latestAttempt = { id, activationId: activation?.id, isCurrent }
  return (): EnxRunMetadata => ({
    attemptId: id,
    currentness: isCurrent() ? 'current' : 'superseded',
  })
}

let selectedSession: {
  startup: ReturnType<typeof selectedDocumentStartup>
  pending: boolean
  ready: boolean
  access?: LearningAccess
  requireSignedIn?: boolean
  relayProcessing: boolean
} | undefined
let pendingPopupStartup: SelectedStartup | undefined

async function startPopupSession(
  binding: SelectedStartup,
  isCurrent: () => boolean,
  resolveSiteSelection?: SiteAdapter['resolveSelectedDocument']
) {
  pendingPopupStartup = binding
  const token = binding.generation
  const report = (status: LearningModeStatus) => {
    if (isCurrent()) reportStatus(status)
  }
  try {
    const siteSelection = resolveSiteSelection?.()
    if (siteSelection?.eligible && resolveSiteSelection) {
      return await startSelectedSession(token, binding, siteSelection.selection, resolveSiteSelection, isCurrent)
    }
    const outcome = await runLearningMode(report, token)
    if (!isCurrent() || resolveSiteSelection || window.location.hostname === 'mail.163.com' ||
        outcome.ok || (outcome.reason !== 'no-article-node' && outcome.reason !== 'no-words')) {
      return outcome
    }
    const resolve = await selectSingleReadableFrame(document, async child => {
      const location = new URL(child.URL)
      const adapter = resolveSiteAdapter(location, siteOrigins, { page: child })
      if (adapter.pageSupport?.(location)) return false
      const area = await resolveLookupArea(lookupAreaOptions(adapter), { loadReadability }, child)
      return area.nodes.some(node => WordProcessor.collectTextNodes(node, adapter.lookupExcludedSelectors).length > 0)
    }, isCurrent)
    const selection = resolve?.().selection
    if (!resolve || !selection || !isCurrent()) return outcome
    learningModeOwner.release(token)
    return await startSelectedSession(token, binding, selection, resolve, isCurrent)
  } finally {
    if (pendingPopupStartup === binding) pendingPopupStartup = undefined
  }
}

async function startSelectedSession(
  token: number,
  binding: Parameters<typeof selectedDocumentStartup>[0],
  selection: Parameters<typeof selectedDocumentStartup>[1],
  resolve: Parameters<typeof selectedDocumentStartup>[2],
  isAttemptCurrent: () => boolean,
  options?: Parameters<typeof selectedDocumentStartup>[5]
) {
  if (!isAttemptCurrent() || !learningModeOwner.canStart(token)) return failed('no-article-node')
  const selected: NonNullable<typeof selectedSession> = {
    pending: true,
    ready: false,
    requireSignedIn: options?.requireSignedIn,
    relayProcessing: !options?.retained || options.requireSignedIn === true,
    startup: selectedDocumentStartup(binding, selection, resolve,
      () => !selected.pending || isAttemptCurrent(),
      (): TargetLossEvidence | undefined => {
        if (choiceSelected === selected) {
          selected.startup.stop()
          return
        }
        if (!learningModeOwner.isCurrent(token)) return
        const before = readActivationEvidence(activationScope)
        selectedSession = undefined
        if (selected.ready) notifyPanelLanguage({ type: 'explanationLanguageAuthorityChanged' })
        learningModeOwner.authorize()
        const after = readActivationEvidence(activationScope)
        const targetLoss = before && after ? { before, after } : undefined
        reportStatus({ status: 'off' }, targetLoss)
        return targetLoss
      }, options
    ),
  }
  selectedSession = selected
  const outcome = await learningModeOwner.start(token, {
    start: async () => {
      const result = await selected.startup.start()
      selected.access = result.access
      return result
    },
    stop: ({ keepPopover } = {}) => {
      if (choiceSelected === selected) selected.startup.pause()
      else selected.startup.stop(keepPopover)
      if (selectedSession !== selected) return
      selectedSession = undefined
      if (selected.ready) notifyPanelLanguage({ type: 'explanationLanguageAuthorityChanged' })
      if (currentStatus.status !== 'off') reportStatus({ status: 'off' })
    },
  }).catch(() => failed('error'))
  selected.pending = false
  if (outcome.ok && isAttemptCurrent()) {
    selected.ready = true
    notifyPanelLanguage({ type: 'explanationLanguageAuthorityChanged' })
  } else {
    selected.startup.stop()
    if (selectedSession === selected) selectedSession = undefined
  }
  if (isAttemptCurrent()) {
    reportStatus(options?.retained && !options.requireSignedIn && !outcome.ok
      ? { status: 'off' }
      : statusForOutcome(outcome))
  }
  return outcome
}
const childKey = ({ topDocumentId, activationId, generation }: SelectedStartup) =>
  JSON.stringify([topDocumentId, activationId, generation])
const pendingChildren = new Map<string, boolean>()
let activeChild: {
  key: string
  generation: number
  token: number
  requireSignedIn: boolean
  access?: LearningAccess
} | undefined

function clearAccountData() {
  clearAccountLanguage()
  reviewList.clear()
  pagePrefetch.reset()
}

function stopForSessionLoss() {
  runAccess = 'signed-out'
  learningModeOwner.authorize({ keepPopover: true })
  if (overlayController.currentElement()) showSignedOut(contentScriptStore)
}

function restartSelectedAfterSignIn() {
  const selected = selectedSession
  if (!selected) return false
  if (selected.requireSignedIn || selected.access === 'signed-in') return true
  if (!selected.ready || selected.access !== 'anonymous') {
    learningModeOwner.authorize()
    return true
  }
  if (!selected.startup.recheck().valid) return true
  const { startup, selection, resolve, target } = selected.startup.binding()
  if (!target) return true

  // Retire the old generation without publishing off between ready and processing.
  selectedSession = undefined
  const token = learningModeOwner.authorize()
  reportStatus({ status: 'processing' })
  notifyPanelLanguage({ type: 'explanationLanguageAuthorityChanged' })
  const metadata = captureRunAttempt(token, true)
  void startSelectedSession(
    token, { ...startup, activationId: crypto.randomUUID(), generation: token }, selection, resolve,
    () => metadata().currentness === 'current', { retained: target, requireSignedIn: true }
  )
  return true
}

function clearChildAccount(firstSignIn: boolean, keepPopover = false) {
  for (const [key, requireSignedIn] of pendingChildren) {
    if (!firstSignIn || !requireSignedIn) pendingChildren.delete(key)
  }
  // This generation already performed its account cleanup before starting.
  if (firstSignIn && activeChild && learningModeOwner.isCurrent(activeChild.token) &&
      (activeChild.requireSignedIn || activeChild.access === 'signed-in')) return
  clearAccountData()
  if (keepPopover) stopForSessionLoss()
  else {
    hideCurrentOverlay()
    learningModeOwner.authorize()
  }
}

type LanguageRequest = Extract<ContentRequest, { action:
  'getCurrentExplanationLanguage' | 'setCurrentExplanationLanguage' | 'refreshExplanationLanguagePreferences'
}>

const activeLanguageChild = () => selectedSession?.ready && selectedSession.startup.recheck().valid
  ? selectedSession
  : undefined

const isStaleChildLanguageRequest = (startup?: SelectedStartup) =>
  Boolean(
    startup &&
      (activeChild?.key !== childKey(startup) ||
        !learningModeOwner.isCurrent(activeChild.token))
  )

async function relayLanguageRequest<Request extends LanguageRequest>(
  request: Request,
  retryOnAuthorityChange: boolean
): Promise<
  | { relayed: false }
  | { relayed: true; reply: ContentResponseOf<Request>; documentId: string }
> {
  for (let child = activeLanguageChild(); child; child = activeLanguageChild()) {
    const { target, startup } = child.startup.binding()
    if (!target) break
    const result = await child.startup.relay(target.documentId, {
      ...request,
      startup,
    })
    const reply = (
      'ok' in result && result.ok ? result.reply : undefined
    ) as ContentResponseOf<Request>
    if (retryOnAuthorityChange && child !== activeLanguageChild()) continue
    return { relayed: true, reply, documentId: target.documentId }
  }
  return { relayed: false }
}

async function startSelectedChild(startup: SelectedStartup, requireSignedIn = false) {
  const rejected = failed('no-article-node')
  if (window.parent === window || standDown.isStoodDown()) return rejected
  const key = childKey(startup)
  if (pendingChildren.has(key)) return rejected
  pendingChildren.set(key, requireSignedIn)
  let authorized = true
  const verify = async (processing = false) => {
    if (!authorized || !pendingChildren.has(key)) return false
    const reply = await sendToBackgroundFromPage({
      type: 'authorizeSelectedChild', startup, ...(processing && { processing }),
    })
    return (authorized = authorized && pendingChildren.has(key) && 'allowed' in reply && reply.allowed)
  }
  try {
    if (!(await verify()) || standDown.isStoodDown() ||
        (activeChild && activeChild.generation >= startup.generation)) return rejected
    const token = learningModeOwner.authorize()
    const admitted: NonNullable<typeof activeChild> = { key, generation: startup.generation, token, requireSignedIn }
    activeChild = admitted
    articleChoice.abandon()
    if (requireSignedIn) clearAccountData()
    const outcome = await runLearningMode(status => {
      if (status.status === 'processing') void verify(true)
    }, token, verify, requireSignedIn)
    if (learningModeOwner.isCurrent(token) && await verify() && learningModeOwner.isCurrent(token)) {
      if (outcome.ok) admitted.access = runAccess
      return { ...outcome, access: runAccess }
    }
    if (learningModeOwner.isCurrent(token)) learningModeOwner.authorize()
    return rejected
  } finally {
    pendingChildren.delete(key)
  }
}

const handleEnableRequest = (
  request:
    | ContentExchanges['activateLearningMode']['request']
    | ContentExchanges['enxRun']['request']
): PageActionResponse | Promise<PageActionResponse> => {
  if (
    request.action === 'activateLearningMode' &&
    (window.parent !== window ||
      standDown.isStoodDown() ||
      !request.approval ||
      !matchesActivationEvidence(request.approval, activationScope))
  ) {
    return { success: false, currentness: 'superseded' }
  }
  const conditional = request.action === 'enxRun' && 'grantGeneration' in request
  const captured = request.action === 'enxRun' ? request.grantGeneration : undefined
  if (
    conditional &&
    (window.parent !== window ||
      standDown.isStoodDown() ||
      captured === undefined ||
      !learningModeOwner.canStart(captured))
  ) {
    return {
      success: false,
      ...captureRunAttempt(captured ?? -1, false)(),
    }
  }
  articleChoice.abandon()
  userTurnedLearningModeOff = false
  const token =
    conditional && captured !== undefined
      ? captured
      : learningModeOwner.authorize()
  const activation = request.action === 'activateLearningMode' && request.activationId
    ? { id: request.activationId, approval: request.approval }
    : undefined
  const metadata = captureRunAttempt(token, window.parent === window, activation)
  // ADR-010 Decision 1: an adapter can match the host but declare the
  // current page out of scope (X list/timeline pages vs a tweet detail
  // page). Abort with the adapter's message rather than silently doing
  // nothing.
  const adapter = pageAdapter()
  const topDocumentId = request.action === 'activateLearningMode'
    ? request.selectedTopDocumentId : undefined
  const resolve = adapter.resolveSelectedDocument
  const binding = topDocumentId && activation
    ? { topDocumentId, activationId: activation.id, generation: token } : undefined
  const unsupportedReason = adapter.pageSupport?.(window.location)
  if (unsupportedReason) {
    return {
      success: false,
      reason: 'unsupported-page',
      error: unsupportedReason,
      ...metadata(),
    }
  }

  const run = binding
    ? startPopupSession(binding, () => metadata().currentness === 'current', resolve)
    : runLearningMode(reportStatus, token)
  return run
    .then((outcome): PageActionResponse => {
      const receipt = metadata()
      // A failed run used to answer success:true, so the popup showed
      // "completed" over a page with nothing highlighted.
      return outcome.ok
        ? { success: true, completed: true, ...receipt }
        : {
            success: false,
            reason: outcome.reason,
            adapter: adapter.name,
            error: failureMessage(outcome.reason),
            ...receipt,
          }
    })
    .catch((error: unknown): PageActionResponse => {
      console.error('Error enabling ENX:', error)
      const message =
        typeof error === 'object' &&
        error !== null &&
        'message' in error &&
        typeof error.message === 'string'
          ? error.message
          : undefined
      return {
        success: false,
        error: message,
        ...metadata(),
      }
    })
}

const contentMessageHandlers: ContentMessageHandlers = {
  getReadingDocument: () => {
    if (!readingPositionsEnabled() && !pinnedSentencesEnabled()) return null
    const bookKey = readingPositions.bookKey()
    const sourceUrl = savedPageKey(window.location.href)
    return bookKey && sourceUrl && !standDown.isStoodDown()
      ? { bookKey, sourceUrl }
      : null
  },

  locateSentence: request =>
    locateLocalSentence(request.source).then(
      success => ({ success }),
      () => ({ success: false })
    ),

  beginPinnedExcerpt: request =>
    Boolean(
      pinnedSentencesEnabled() &&
        !standDown.isStoodDown() &&
        positionSession &&
        positionSession === request.source?.binding &&
        tomeshelfExcerpt.begin(request.source, request.key)
    ),

  pinnedExcerptResult: request => {
    if (
      !pinnedSentencesEnabled() ||
      standDown.isStoodDown() ||
      !positionSession ||
      positionSession !== request.binding
    ) {
      return null
    }
    return tomeshelfExcerpt
      .result(request.key, request.retry)
      .then(result => result, () => null)
  },

  dismissPagePopover: () => {
    hideCurrentOverlay()
    return { success: true }
  },

  stopPronunciation: request => {
    handleRemoteStopPronunciation(
      typeof request.requestId === 'string' ? request.requestId : undefined
    )
    return { success: true }
  },

  // ADR-053 Decision 4: a word looked up in this tab's Side Panel. Record
  // its new review stage and repaint, same as a lookup on the page itself.
  // Nothing is painted while no paint window is active.
  panelWordLookup: ({ word, ecp }) => {
    wordCache[wordKey(word)] = ecp
    wordChanged(word)
    return { success: true }
  },

  captureGrantActivation: () => {
    const generation = learningModeOwner.generation()
    return {
      generation:
        window.parent === window &&
        !standDown.isStoodDown() &&
        learningModeOwner.canStart(generation)
          ? generation
          : null,
    }
  },

  validateEnxRun: request => ({
    currentness:
      latestAttempt?.isCurrent() &&
      (!pendingPopupStartup || pendingPopupStartup.activationId !== latestAttempt.activationId) &&
      (!selectedSession?.pending || selectedSession.startup.activationId !== latestAttempt.activationId) &&
      (request.activationId != null || request.attemptId != null) &&
      (request.activationId == null || latestAttempt.activationId === request.activationId) &&
      (request.attemptId == null || latestAttempt.id === request.attemptId)
        ? 'current'
        : 'superseded',
  }),

  validateSelectedChild: request => {
    const allowed = selectedSession?.pending === true && selectedSession.startup.allows(
      request.startup, request.documentId, request.frameId
    )
    if (allowed && selectedSession?.relayProcessing && request.processing && currentStatus.status !== 'processing') {
      reportStatus({ status: 'processing' })
    }
    return { allowed }
  },

  cancelSelectedStartup: request => {
    if ((pendingPopupStartup && pendingPopupStartup.activationId === request.activationId &&
        learningModeOwner.isCurrent(pendingPopupStartup.generation)) ||
        (selectedSession?.pending && selectedSession.startup.activationId === request.activationId)) {
      learningModeOwner.authorize()
      if (latestAttempt?.activationId === request.activationId) latestAttempt = undefined
    }
    return { success: true }
  },

  startSelectedChild: request =>
    startSelectedChild(request.startup, request.requireSignedIn)
      .then(result => result, () => failed('error')),

  cancelSelectedChild: request => {
    const key = childKey(request.startup)
    pendingChildren.delete(key)
    if (activeChild?.key === key && learningModeOwner.isCurrent(activeChild.token)) {
      if (request.keepPopover) {
        clearAccountData()
        stopForSessionLoss()
      } else {
        learningModeOwner.authorize()
      }
    }
    return { success: true }
  },

  activateLearningMode: handleEnableRequest,
  enxRun: handleEnableRequest,

  enxStop: request => {
    if (
      request.approval &&
      !matchesActivationEvidence(request.approval, activationScope)
    ) {
      return { success: false }
    }
    articleChoice.abandon()
    userTurnedLearningModeOff = true
    learningModeOwner.authorize()
    // A signed-out popover outlives learning mode.
    hideCurrentOverlay()
    const evidence = readActivationEvidence(activationScope)
    return evidence ? { success: true, evidence } : { success: true }
  },

  // #526: back from an ADR-020 sign-in. Silent like page-load auto-enable,
  // so the outcome goes to the badge only. runWithStatus drops a
  // superseded run's reports, so this run never clears a newer one's.
  autoEnableOnSignInReturn: () => {
    if (window.parent !== window || selectedSession) {
      return { success: true }
    }
    articleChoice.abandon()
    const token = learningModeOwner.authorize()
    void autoEnableOnSignInReturn({
      isPageSupported,
      enable: () =>
        runAutoLearningMode(token, status =>
          reportStatus(withoutErrorBadge(status))
        ),
      isCurrent: () => learningModeOwner.isCurrent(token),
      disable: () => learningModeOwner.authorize(),
      keepsWatching: isSpaPage,
      clearStatus: () => reportStatus({ status: 'off' }),
    })
    return { success: true }
  },

  refreshExplanationLanguagePreferences: async request => {
    if (isStaleChildLanguageRequest(request.startup)) return undefined
    const relayed = await relayLanguageRequest(request, true)
    return relayed.relayed
      ? relayed.reply
      : refreshExplanationLanguagePreferences()
  },

  getCurrentExplanationLanguage: async request => {
    if (isStaleChildLanguageRequest(request.startup)) return undefined
    const relayed = await relayLanguageRequest(request, true)
    if (relayed.relayed) {
      return { ...relayed.reply, documentId: relayed.documentId }
    }
    return currentLanguageReply(visitLanguage)
  },

  setCurrentExplanationLanguage: async request => {
    if (isStaleChildLanguageRequest(request.startup)) return undefined
    // No child to relay to: the visit-language write stays in the same turn
    // as the startup check, so a startup admitted afterwards cannot take it.
    // The handler stays async so the reply is delivered on a later turn.
    const child = activeLanguageChild()
    if (!child?.startup.binding().target) {
      return setCurrentLanguageReply(request, visitLanguage)
    }
    const relayed = await relayLanguageRequest(request, false)
    return relayed.relayed
      ? relayed.reply
      : setCurrentLanguageReply(request, visitLanguage)
  },

  getLearningModeStatus: () => {
    const targetLoss = selectedSession?.startup.recheck().targetLoss
    return { status: currentStatus, ...(targetLoss && { targetLoss }) }
  },

  chooseArticle: () => articleChoice.start(),
  useAutomaticArticle: () => articleChoice.useAutomatic(),
  getArticleChoice: () => articleChoice.status(),

  // ADR-076: the page's half of the popup's "Send feedback" context.
  getFeedbackContext: () => currentPageFeedbackContext(),

  getPageInfo: () => ({
    title: document.title,
    url: window.location.href,
    isEnxEnabled: session !== null,
  }),

  accountChanged: request => {
    if (window.parent !== window) {
      clearChildAccount(request.firstSignIn === true)
      return { success: true }
    }
    if (request.childrenOnly) {
      return { success: true }
    }
    articleChoice.abandon()
    clearAccountData()
    // ADR-162: signing in while anonymous learning mode is on keeps it on
    // and re-runs under the account (review list, paint, reading tracker).
    const resumeAfterAnonymous = session !== null && runAccess === 'anonymous'
    hideCurrentOverlay()
    if (request.firstSignIn && restartSelectedAfterSignIn()) {
      return { success: true }
    }
    if (resumeAfterAnonymous) {
      void runLearningMode()
    } else {
      learningModeOwner.authorize()
    }
    return { success: true }
  },

  // ADR-162: the browser's first sign-in. Only a tab reading anonymously
  // re-runs; the others are left as they are.
  firstSignIn: request => {
    if (window.parent === window && !request.childrenOnly && choiceSelected) articleChoice.abandon()
    if (window.parent !== window) {
      clearChildAccount(true)
    } else if (!request.childrenOnly && !restartSelectedAfterSignIn() && runAccess === 'anonymous') {
      runAccess = 'signed-in'
      articleChoice.abandon()
      clearAccountLanguage()
      if (session !== null) {
        hideCurrentOverlay()
        void runLearningMode()
      } else {
        learningModeOwner.authorize()
      }
    }
    return { success: true }
  },

  // #236: the session ended. Learning mode stops, an open word popover
  // stays and shows the signed-out state; nothing goes on the page.
  sessionExpired: request => {
    articleChoice.abandon()
    const cause: SessionLossCause =
      request.cause === 'signed-out' ? 'signed-out' : 'expired'
    if (window.parent !== window) {
      clearChildAccount(false, true)
    } else {
      const wasEnabled = session !== null || selectedSession !== undefined
      clearAccountData()
      stopForSessionLoss()
      if (wasEnabled) reportStatus(statusAfterSessionLoss(cause))
    }
    return { success: true }
  },
}

// Listen for messages from the popup or background
chrome.runtime.onMessage.addListener(
  createContentMessageListener(contentMessageHandlers, request => {
    const action = (request as { action?: unknown } | null)?.action
    console.log(
      'Content script received message:',
      typeof action === 'string' &&
        ['locateSentence', 'beginPinnedExcerpt', 'pinnedExcerptResult'].includes(action)
        ? action
        : request
    )
  })
)

// ::highlight() rules for each review-stage bucket (ADR-011 Decision 1 /
// E1), plus the sentence / clicked-word washes (ADR-025 / ADR-085). Starts
// on the light palette; processArticleContent rewrites for the page tone
// (ADR-086). CSS.highlights registers which Ranges are in bucket N; these
// rules paint them. No cursor or :hover rule -- the article is untouched
// and every word is clickable, so there's nothing to hint at.
const highlightStyles = document.createElement('style')
highlightStyles.setAttribute('data-enx-highlight-styles', 'true')
highlightStyles.textContent = hostPageHighlightCss('light')
if (!document.head.querySelector('style[data-enx-highlight-styles]')) {
  document.head.appendChild(highlightStyles)
}

// Live-apply the "highlight vocabulary while reading" toggle (ADR-011
// Decision 3): while learning mode is on, a flip from the popup or options
// page repaints or clears the ENX highlights immediately -- no reload, no
// re-fetch (wordCache is untouched). click-to-lookup is unaffected. Off
// keeps the article's blocks; on starts a new paint window over them.
onWordHighlightEnabledChange(enabled => {
  if (session === null || standDown.isStoodDown()) return
  highlightPreference.changed(enabled)
})

// Clean up on page unload
window.addEventListener('beforeunload', () => {
  hideCurrentOverlay()
})

// #561: stand down any orphan already on the page.
standDown.announce()

const explicitBootstrap = grantBootstrapIntent('take')
const startAutoEnable = () => {
  if (window.parent !== window || explicitBootstrap) return
  articleChoice.abandon()
  const token = learningModeOwner.authorize()
  return maybeAutoEnable({
    askBackground: async () => {
      const response = await sendToBackgroundFromPage({ type: 'shouldAutoEnable' })
      return 'autoEnable' in response && response.autoEnable === true
    },
    isPageSupported,
    enable: () => runAutoLearningMode(token),
    disable: () => learningModeOwner.authorize(),
    keepsWatching: isSpaPage,
    isCurrent: () =>
      learningModeOwner.isCurrent(token) && !standDown.isStoodDown(),
  })
}

// ADR-088 Decision 1: late recognition of tomeshelf after the content script
// started. Switch once; a superseded auto-enable must not roll back after.
const observeTomeshelfBook = () => {
  let bookKey = readingPositions.bookKey()
  const observer = new MutationObserver(() => {
    const current = readingPositions.bookKey()
    if (current === bookKey) return
    bookKey = current
    readingResume.close()
  })
  observer.observe(document.head, { childList: true, subtree: true, attributes: true })
  const disconnectRecognition = disconnectTomeshelfWatch
  disconnectTomeshelfWatch = () => {
    disconnectRecognition()
    observer.disconnect()
  }
}
const onTomeshelfRecognised = () => {
  if (standDown.isStoodDown()) return
  tomeshelfSticky = true
  observeTomeshelfBook()
  if (session !== null) {
    articleChoice.abandon()
    void runLearningMode()
    return
  }
  if (userTurnedLearningModeOff) return
  void startAutoEnable()
}

disconnectTomeshelfWatch = watchTomeshelfRecognition({
  isTomeshelf: () => pageAdapter().name === 'tomeshelf',
  onRecognised: onTomeshelfRecognised,
  root: document.head ?? document.documentElement,
}).disconnect
if (tomeshelfSticky) observeTomeshelfBook()

// adr-039: on a site the user chose "Always enable on this site" for, turn
// learning mode on at load. Every failure is silent (home and list pages on
// the same origin have no article); the popup button stays the loud path.
void startAutoEnable()

console.log('ENX Content script ready')
