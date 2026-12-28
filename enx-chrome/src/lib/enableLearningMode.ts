import type { ArticleChoiceStatus } from '@/lib/articleChoice'
import { failureMessage, type EnableFailureReason } from '@/lib/enableOutcome'
import type { PageFeedbackContext } from '@/lib/feedback'
import type { LearningModeStatus } from '@/lib/learningModeStatus'
import { sendToTab } from '@/lib/messaging'

export interface EnxRunMetadata {
  attemptId: string
  currentness: 'current' | 'superseded'
}

// Older content scripts and injection failures may lack attempt metadata.
export interface EnxRunResponse extends Partial<EnxRunMetadata> {
  completed?: boolean
  success: boolean
  reason?: EnableFailureReason
  error?: string
  adapter?: string
}

const NO_RECEIVER_MESSAGE = 'Receiving end does not exist'

export function isNoReceiverError(err: unknown): boolean {
  return err instanceof Error && err.message.includes(NO_RECEIVER_MESSAGE)
}

// The declarative content_scripts[0] js list is the bundle the build hashed.
// Tab injection and exact-document injection refuse an empty list. Auto-enable
// reads the same list and skips registration when it is empty.
export function manifestContentScriptFiles(): string[] {
  return chrome.runtime.getManifest().content_scripts?.[0]?.js ?? []
}

export function requiredManifestContentScriptFiles(): string[] {
  const files = manifestContentScriptFiles()
  if (files.length === 0) {
    throw new Error('No content script registered in the manifest')
  }
  return files
}

async function injectContentScript(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: requiredManifestContentScriptFiles(),
  })
}

export function enableLearningModeOnTab(
  tabId: number
): Promise<EnxRunResponse> {
  return sendPageActionOnTab(tabId, 'enxRun')
}

export interface PageActionResponse extends EnxRunResponse {
  available?: boolean
  choice?: ArticleChoiceStatus
  picking?: boolean
}

type PageAction = 'enxRun' | 'chooseArticle' | 'useAutomaticArticle'

export async function sendPageActionOnTab(
  tabId: number,
  action: PageAction
): Promise<PageActionResponse> {
  try {
    return await sendPageAction(tabId, action)
  } catch (err) {
    if (!isNoReceiverError(err)) throw err
  }

  try {
    await injectContentScript(tabId)
  } catch (error) {
    // The browser itself refused the injection (chrome://, the Web Store,
    // a PDF viewer, ...) -- no retry can help, so this is a distinct,
    // permanent failure reason (adr-034 Decision 2), not the generic
    // "reload the extension" text that only fit the old always-injected
    // whitelist. The popup only shows the generic line, so the browser's
    // own reason (lost activeTab grant, restricted URL, ...) goes to the
    // console -- without it there is no telling these cases apart.
    console.warn(
      `[ENX] content script injection blocked on tab ${tabId}:`,
      error
    )
    return {
      success: false,
      reason: 'injection-blocked',
      error: failureMessage('injection-blocked'),
    }
  }

  return await sendPageActionWithRetry(tabId, action)
}

async function sendPageAction(
  tabId: number,
  action: PageAction
): Promise<PageActionResponse> {
  return normalizePageActionResponse(
    await sendToTab(tabId, { action }, { frameId: 0 })
  )
}

export function normalizePageActionResponse<T extends EnxRunResponse>(response: T): T {
  // A tab can still have a content script from before ADR-152.
  if (
    !response?.success &&
    (response?.reason === 'not-english' || response?.reason === 'no-words')
  ) {
    return { ...response, error: failureMessage(response.reason) }
  }
  return response
}

const receiverRetryDelaysMs = [100, 250, 500, 1000]

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// The injected file is CRXJS's loader IIFE (dist/assets/*-loader-*.js): it
// kicks off an async import() of the real content-script bundle and its
// top-level code returns before that import finishes, so
// chrome.scripting.executeScript() resolving does NOT mean the real
// addListener call has run yet. A single immediate retry can still lose
// that race and throw the raw "Receiving end does not exist" straight at
// the user -- back off and retry a few times before giving up.
export async function retryContentReceiver<T>(
  send: () => Promise<T>,
  exhausted: () => T
): Promise<T> {
  for (const delay of receiverRetryDelaysMs) {
    await sleep(delay)
    try {
      return await send()
    } catch (err) {
      if (!isNoReceiverError(err)) throw err
    }
  }
  return exhausted()
}

function sendPageActionWithRetry(
  tabId: number,
  action: PageAction
): Promise<PageActionResponse> {
  // Injection itself succeeded but the script never came up listening --
  // something past our control (slow network on the second chunk, an
  // uncaught error before addListener runs). The raw browser message isn't
  // useful to a user, so this becomes the generic failure reason rather
  // than propagating "Receiving end does not exist" verbatim.
  return retryContentReceiver(
    () => sendPageAction(tabId, action),
    () => ({
      success: false,
      reason: 'error',
      error: failureMessage('error'),
    })
  )
}

// Turns learning mode off and leaves the page as it was: the highlights are
// CSS Custom Highlights (ADR-011), so clearing them unwraps nothing. Ordinary
// controls target the top frame (ADR-154). A tab with no content script has nothing on,
// so it is left alone rather than injected into.
export async function disableLearningModeOnTab(tabId: number): Promise<void> {
  try {
    await sendToTab(tabId, { action: 'enxStop' }, { frameId: 0 })
  } catch (err) {
    if (!isNoReceiverError(err)) throw err
  }
}

// #526: page-load auto-enable again, after an ADR-020 sign-in return. Unlike
// enxRun its failures are silent (adr-039 Decision 4), so the content script
// answers at once and the outcome shows only on the badge. Only the top
// frame owns the status. A tab with no content script is left alone: an
// auto-enabled site always has one.
export async function autoEnableOnSignInReturnOnTab(
  tabId: number
): Promise<void> {
  try {
    await sendToTab(
      tabId,
      { action: 'autoEnableOnSignInReturn' },
      { frameId: 0 }
    )
  } catch (err) {
    if (!isNoReceiverError(err)) throw err
  }
}

// What learning mode is doing on the tab right now, so the popup's button
// matches a page that was auto-enabled (adr-039) or enabled from an earlier
// popup. Only the top frame owns the status, as with the badge. A tab with no
// content script, or one the browser won't message, is simply off.
export async function getLearningModeStatusOnTab(
  tabId: number,
  target: chrome.tabs.MessageSendOptions = { frameId: 0 }
): Promise<LearningModeStatus> {
  try {
    const response = await sendToTab(
      tabId,
      { action: 'getLearningModeStatus' },
      target
    )
    return response?.status ?? { status: 'off' }
  } catch {
    return { status: 'off' }
  }
}

// The article choice on the tab, for the popup's "Article area" section. Like
// getLearningModeStatusOnTab it never injects (ADR-034 Decision 2): a tab with
// no content script has applied no choice, so it shows automatic detection,
// with `available` worked out by the popup from the tab URL. Only the
// "Choose article" click injects, through sendPageActionOnTab.
export async function getArticleChoiceOnTab(
  tabId: number,
  available: boolean
): Promise<PageActionResponse> {
  try {
    const response = await sendToTab(
      tabId,
      { action: 'getArticleChoice' },
      { frameId: 0 }
    )
    // Older status replies only include the saved text, without a reason.
    if (response?.success) {
      switch (response.error) {
        case "This article isn't in English, so Catglish leaves it as it is.":
          return { ...response, error: failureMessage('not-english') }
        case 'No English words to highlight were found on this page.':
          return { ...response, error: failureMessage('no-words') }
      }
    }
    return response
  } catch (err) {
    if (!isNoReceiverError(err)) throw err
    return { success: true, available }
  }
}

// What the tab's page adds to the popup's feedback (ADR-076). Never injects
// (ADR-034 Decision 2): a tab with no content script, or one the browser
// won't message, has learning mode off and nothing more to say.
export async function getFeedbackContextOnTab(
  tabId: number
): Promise<PageFeedbackContext> {
  try {
    const response = await sendToTab(
      tabId,
      { action: 'getFeedbackContext' },
      { frameId: 0 }
    )
    return response ?? { learningMode: false }
  } catch {
    return { learningMode: false }
  }
}
