// adr-039: the optional host permissions the user granted ARE the list of
// auto-enable sites -- nothing is stored besides Chrome's own grant record.
// This module keeps the dynamically registered content scripts in line with
// those grants and answers the content script's "should I turn on?".

import {
  isRequiredHost,
  isSitePattern,
  sitePatternFor,
  type AutoEnableManifest,
} from '@/lib/autoEnableSite'
import {
  manifestContentScriptFiles,
  isNoReceiverError,
  retryContentReceiver,
} from '@/lib/enableLearningMode'
import { observeAutoEnableStartup } from '@/e2e-support/autoEnableStartup'
import { chromeExactDocumentBrowser } from './documentOperations'
import { grantBootstrapIntent } from '@/lib/grantBootstrap'
import { sendToTab } from '@/lib/messaging'
import {
  mayTurnOnLearningMode,
  type LearningAccess,
} from '@/lib/learningAccess'
import {
  canEnableOnSignInReturn,
  type LearningModeStatus,
} from '@/lib/learningModeStatus'

const SCRIPT_ID_PREFIX = 'auto-enable:'

const manifest = () => chrome.runtime.getManifest() as AutoEnableManifest

export async function grantedAutoEnableSites(): Promise<string[]> {
  const { origins = [] } = await chrome.permissions.getAll()
  const m = manifest()
  return origins.filter(
    pattern => isSitePattern(pattern) && !isRequiredHost(pattern, m)
  )
}

export async function reconcileAutoEnableScripts(): Promise<void> {
  const staticMatches = new Set(manifest().content_scripts?.[0]?.matches ?? [])
  const files = manifestContentScriptFiles()

  // Sites the static content script already covers must not get a second
  // copy injected; the static one asks shouldAutoEnable itself.
  const wanted = (await grantedAutoEnableSites()).filter(
    site => !staticMatches.has(site)
  )
  const wantedIds = new Set(wanted.map(site => SCRIPT_ID_PREFIX + site))

  const current = (await chrome.scripting.getRegisteredContentScripts()).filter(
    script => script.id.startsWith(SCRIPT_ID_PREFIX)
  )
  // An extension update renames the hashed bundle; a registration pointing at
  // the old file is as good as missing.
  const upToDate = (script: chrome.scripting.RegisteredContentScript) =>
    JSON.stringify(script.js ?? []) === JSON.stringify(files)

  const stale = current
    .filter(script => !wantedIds.has(script.id) || !upToDate(script))
    .map(script => script.id)
  const kept = new Set(
    current.filter(script => !stale.includes(script.id)).map(s => s.id)
  )
  const missing = wanted.filter(site => !kept.has(SCRIPT_ID_PREFIX + site))

  if (stale.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: stale })
  }
  if (missing.length > 0 && files.length > 0) {
    await chrome.scripting.registerContentScripts(
      missing.map(site => ({
        id: SCRIPT_ID_PREFIX + site,
        matches: [site],
        js: files,
        runAt: 'document_end' as const,
        persistAcrossSessions: true,
      }))
    )
  }
}

interface GrantCandidate {
  getStatus: () => Promise<LearningModeStatus>
  enable: () => Promise<unknown>
}

export interface EnableOnGrantDeps {
  learningAccess: () => Promise<LearningAccess>
  reconcile: () => Promise<void>
  capture: (tabId: number, site: string) => Promise<GrantCandidate | undefined>
}

export async function captureGrantCandidate(
  tabId: number,
  site: string
): Promise<GrantCandidate | undefined> {
  const browser = chromeExactDocumentBrowser()
  try {
    const top = (await browser.probe(tabId, true)).find(
      frame => frame.frameId === 0
    )
    if (!top || sitePatternFor(top.url) !== site) return
    const options = { documentId: top.documentId }
    const capture = () =>
      sendToTab(tabId, { action: 'captureGrantActivation' }, options)
    let reply: Awaited<ReturnType<typeof capture>> | undefined
    try {
      reply = await capture()
    } catch (error) {
      if (!isNoReceiverError(error)) throw error
      const target = { tabId, documentIds: [top.documentId] }
      await chrome.scripting.executeScript({
        target,
        func: grantBootstrapIntent,
        args: ['set'],
      })
      try {
        await browser.inject(tabId, top.documentId)
        reply = await retryContentReceiver(capture, () => undefined)
      } finally {
        await chrome.scripting
          .executeScript({
            target,
            func: grantBootstrapIntent,
            args: ['cancel'],
          })
          .catch(() => {})
      }
    }
    const generation = reply?.generation
    if (typeof generation !== 'number') return
    return {
      getStatus: async () =>
        (await sendToTab(tabId, { action: 'getLearningModeStatus' }, options))
          .status,
      enable: () =>
        sendToTab(
          tabId,
          { action: 'enxRun', grantGeneration: generation },
          options
        ),
    }
  } catch {
    return // The captured document disappeared or cannot receive messages.
  }
}

// The popup usually closes under Chrome's permission dialog, so the page the
// user was on gets turned on here, as if they had then pressed "Read with
// Catglish" -- sparing them a second trip to the popup.
export async function enableOnNewlyGrantedSite(
  added: chrome.permissions.Permissions,
  deps: EnableOnGrantDeps
): Promise<void> {
  const m = manifest()
  const sites = new Set(
    (added.origins ?? []).filter(
      pattern => isSitePattern(pattern) && !isRequiredHost(pattern, m)
    )
  )
  // Signed out (not anonymous, ADR-095), shouldAutoEnable says no too:
  // enabling would only show a session notice.
  let candidates: (GrantCandidate | undefined)[]
  try {
    const tabs = sites.size ? await chrome.tabs.query({ active: true }) : []
    candidates = await Promise.all(
      tabs.map(async tab => {
        const site = sitePatternFor(tab.url)
        if (tab.id === undefined || !site || !sites.has(site)) return
        return deps.capture(tab.id, site)
      })
    )
  } finally {
    await deps.reconcile()
  }
  if (
    !candidates.some(Boolean) ||
    !mayTurnOnLearningMode(await deps.learningAccess())
  )
    return
  await Promise.all(
    candidates.map(async candidate => {
      if (!candidate) return
      try {
        if ((await candidate.getStatus()).status === 'off')
          await candidate.enable()
      } catch {
        // Navigation cancels this candidate independently of the other tabs.
      }
    })
  )
}

export interface EnableOnSignInReturnDeps {
  getStatus: (tabId: number) => Promise<LearningModeStatus>
  /** Asks the tab's content script to auto-enable, as at page load. */
  enable: (tabId: number) => Promise<unknown>
}

// #526: an ADR-020 sign-in return only refocuses the origin tab, so the
// page-load auto-enable check never runs again there. The caller has
// already confirmed the sign-in.
export async function enableOnSignInReturn(
  originTabId: number,
  deps: EnableOnSignInReturnDeps
): Promise<void> {
  let tab: chrome.tabs.Tab
  try {
    tab = await chrome.tabs.get(originTabId)
  } catch {
    return // Closed while the user signed in.
  }
  if (!(await shouldAutoEnable(tab.url))) return
  if (!canEnableOnSignInReturn(await deps.getStatus(originTabId))) return
  await deps.enable(originTabId)
}

export async function shouldAutoEnable(
  origin: string | undefined
): Promise<boolean> {
  const site = sitePatternFor(origin)
  if (!site) return false
  return (await grantedAutoEnableSites()).includes(site)
}

/** Recover opted-in documents that loaded before Chrome could inject the script. */
export function watchAutoEnableDocuments(reconcile: () => Promise<void>) {
  const observer =
    typeof __ENX_E2E__ !== 'undefined' && __ENX_E2E__
      ? observeAutoEnableStartup()
      : undefined
  const browser = chromeExactDocumentBrowser()
  const queued = new Map<number, chrome.tabs.Tab>()
  const latest = new Map<number, string>()
  const recovering = new Set<string>()
  let startup: Promise<void> | undefined

  async function recover(tab: chrome.tabs.Tab) {
    const tabId = tab.id
    if (tabId === undefined || tab.status === 'loading') return
    const site = sitePatternFor(tab.url)
    if (!site || !(await shouldAutoEnable(tab.url))) return

    const [top] = await browser.probe(tabId, true)
    if (!top || sitePatternFor(top.url) !== site) return
    const { documentId } = top
    if (latest.get(tabId) === documentId || recovering.has(documentId)) return
    latest.set(tabId, documentId)
    recovering.add(documentId)
    observer?.record('detected', documentId)
    const status = async () => {
      observer?.record('probe', documentId)
      const reply = await sendToTab(
        tabId, { action: 'getLearningModeStatus' }, { documentId }
      )
      observer?.record('receiver', documentId)
      return reply
    }
    try {
      try {
        await status()
        return
      } catch (error) {
        if (!isNoReceiverError(error)) throw error
      }
      if (!(await shouldAutoEnable(top.url))) return
      await browser.inject(tabId, documentId)
      await retryContentReceiver(status, () => undefined)
    } finally {
      recovering.delete(documentId)
    }
  }

  const discover = (tab: chrome.tabs.Tab) =>
    recover(tab).catch(() => {
      // A tab can close, navigate or lose access at any point in discovery.
    })

  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status !== 'loading' && change.status !== 'complete') return
    if (startup) queued.set(tabId, tab)
    else return discover(tab)
  })
  chrome.tabs.onRemoved.addListener(tabId => {
    queued.delete(tabId)
    latest.delete(tabId)
  })

  return () =>
    (startup ??= (async () => {
      const tabs = await Promise.resolve()
        .then(() => observer?.beforeReconcile())
        .then(reconcile)
        .then(() => {
          observer?.record('reconciled')
          return chrome.tabs.query({})
        })
        .catch((): chrome.tabs.Tab[] => [])
      for (const tab of tabs ?? []) {
        if (tab.id !== undefined && !queued.has(tab.id)) queued.set(tab.id, tab)
      }
      const candidates = [...queued.values()]
      queued.clear()
      startup = undefined
      await Promise.all(candidates.map(discover))
    })())
}
