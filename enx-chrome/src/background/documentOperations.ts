import { grantBootstrapIntent } from '@/lib/grantBootstrap'
import { sendToTab } from '@/lib/messaging'
import type { SelectedStartup } from '@/lib/learningModeActivation'
import { isNoReceiverError, requiredManifestContentScriptFiles } from '@/lib/enableLearningMode'
import {
  DOCUMENT_DISCOVERY_MARKER,
  readDocumentDiscoveryMarker,
  type DiscoveredFrame,
} from '@/lib/documentDiscovery'
import type {
  ExactDocumentOperation,
  ExactDocumentResponse,
  InjectDocumentResponse,
  ProbeDocumentResponse,
  RelayDocumentResponse,
} from '@/lib/messageContract'

export interface ExactDocumentRequest {
  type?: string
  generation?: unknown
  originatingDocumentId?: unknown
  documentId?: unknown
  message?: unknown
}

export interface ExactDocumentSender {
  tab?: { id?: number }
  frameId?: number
  documentId?: string
}

export async function authorizeSelectedChild(
  startup: SelectedStartup | undefined,
  sender: ExactDocumentSender,
  processing?: boolean
) {
  const tabId = senderTabId(sender.tab?.id)
  const { frameId } = sender
  const documentId = childId(sender.documentId)
  if (
    tabId === undefined ||
    frameId === undefined || !Number.isInteger(frameId) || frameId <= 0 ||
    !documentId || !startup || !childId(startup.topDocumentId)
  ) return { allowed: false }
  // Frame 0 owns the generation even when the worker has just restarted.
  const reply = await sendToTab(tabId, {
    action: 'validateSelectedChild', startup, documentId, frameId,
    ...(processing === true && { processing: true }),
  }, { documentId: startup.topDocumentId }).catch(() => undefined)
  return { allowed: reply?.allowed === true }
}

export interface ExactDocumentBrowser {
  probe(
    tabId: number,
    topOnly?: boolean,
    captureActivation?: boolean
  ): Promise<DiscoveredFrame[]>
  inject(tabId: number, documentId: string): Promise<void>
  relay(
    tabId: number,
    documentId: string,
    message: Record<string, unknown>
  ): Promise<unknown>
}

const OPERATIONS = {
  probeDocumentDiscovery: 'probe',
  injectExactDocument: 'inject',
  relayExactDocument: 'relay',
} as const

function operationOf(type: unknown): ExactDocumentOperation | undefined {
  if (
    type === 'probeDocumentDiscovery' ||
    type === 'injectExactDocument' ||
    type === 'relayExactDocument'
  ) {
    return OPERATIONS[type]
  }
  return undefined
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

// Chrome tab ids are integers. TAB_ID_NONE is -1, and a fractional or
// non-finite id must not reach the scripting or tabs APIs.
function senderTabId(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    return undefined
  }
  return value
}

function childId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function recordMessage(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  return value as Record<string, unknown>
}

function framesFromProbe(results: unknown): DiscoveredFrame[] {
  if (!Array.isArray(results)) throw new Error('probe rejected')
  const frames: DiscoveredFrame[] = []
  for (const item of results) {
    if (!item || typeof item !== 'object') continue
    const row = item as {
      documentId?: unknown
      frameId?: unknown
      result?: unknown
    }
    if (typeof row.documentId !== 'string' || row.documentId.length === 0) {
      continue
    }
    if (typeof row.frameId !== 'number' || !Number.isInteger(row.frameId)) {
      continue
    }
    const value =
      row.result && typeof row.result === 'object'
        ? (row.result as Partial<DiscoveredFrame>)
        : undefined
    frames.push({
      documentId: row.documentId,
      frameId: row.frameId,
      token: typeof value?.token === 'string' ? value.token : null,
      url: typeof value?.url === 'string' ? value.url : '',
      ...(value?.activation && { activation: value.activation }),
    })
  }
  return frames
}

export function chromeExactDocumentBrowser(): ExactDocumentBrowser {
  return {
    async probe(tabId, topOnly, captureActivation) {
      return framesFromProbe(
        await chrome.scripting.executeScript({
          target: topOnly
            ? { tabId, frameIds: [0] }
            : { tabId, allFrames: true },
          func: readDocumentDiscoveryMarker,
          args: captureActivation
            ? [DOCUMENT_DISCOVERY_MARKER, true]
            : [DOCUMENT_DISCOVERY_MARKER],
        })
      )
    },
    async inject(tabId, documentId) {
      await chrome.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        files: requiredManifestContentScriptFiles(),
      })
    },
    relay(tabId, documentId, message) {
      return chrome.tabs.sendMessage(tabId, message, { documentId })
    },
  }
}

export async function withExplicitBootstrap<T>(
  tabId: number,
  documentId: string,
  load: (inject: () => Promise<boolean>) => Promise<T>
): Promise<T> {
  const target = { tabId, documentIds: [documentId] }
  const loader = crypto.randomUUID()
  const intent = (operation: 'set' | 'cancel' | 'release') =>
    chrome.scripting.executeScript({
      target,
      func: grantBootstrapIntent,
      args: [operation, loader],
    })
  await intent('set')
  let started = false
  try {
    return await load(async () => {
      started = true
      await chromeExactDocumentBrowser().inject(tabId, documentId)
      return true
    })
  } finally {
    await intent(started ? 'cancel' : 'release').catch(() => {})
  }
}

function whenFinite(
  generation: number | undefined
): { generation: number } | Record<string, never> {
  return generation === undefined ? {} : { generation }
}

function whenTarget(
  target: string | undefined
): { targetDocumentId: string } | Record<string, never> {
  return target === undefined ? {} : { targetDocumentId: target }
}

function invalidSender(
  operation: ExactDocumentOperation,
  generation: number | undefined,
  target: string | undefined
): ExactDocumentResponse {
  const fields = { ...whenFinite(generation), ...whenTarget(target) }
  switch (operation) {
    case 'probe':
      return { ok: false, operation, reason: 'invalid-sender', ...fields }
    case 'inject':
      return { ok: false, operation, reason: 'invalid-sender', ...fields }
    case 'relay':
      return { ok: false, operation, reason: 'invalid-sender', ...fields }
  }
}

// Spreading the optional generation and target widens the object past the
// operation discriminant, so the return is checked against that operation's
// failure instead of inferred as the whole union.
function openFailure<Op extends ExactDocumentOperation>(
  operation: Op,
  reason: 'conflicting-origin' | 'invalid-request',
  origin: string,
  generation: number | undefined,
  target: string | undefined
): Extract<ExactDocumentResponse, { ok: false; operation: Op }> {
  return {
    ok: false,
    operation,
    reason,
    originatingDocumentId: origin,
    ...whenFinite(generation),
    ...whenTarget(target),
  } as Extract<ExactDocumentResponse, { ok: false; operation: Op }>
}

// The tab and originating document come from Chrome's sender. A request
// tab id is ignored. Invalid-sender keeps a finite generation and a supplied
// child id, and never copies the request's originating document id.
export async function handleExactDocumentOperation(
  request: ExactDocumentRequest,
  sender: ExactDocumentSender,
  browser: ExactDocumentBrowser = chromeExactDocumentBrowser()
): Promise<ExactDocumentResponse> {
  const operation = operationOf(request.type)
  if (!operation) throw new Error('Unknown document operation')

  const generation = finite(request.generation)
  const target = childId(request.documentId)
  const tabId = senderTabId(sender.tab?.id)
  const origin = sender.documentId
  if (
    tabId === undefined ||
    sender.frameId !== 0 ||
    typeof origin !== 'string' ||
    origin.length === 0
  ) {
    return invalidSender(operation, generation, target)
  }

  const claimed = request.originatingDocumentId
  if (typeof claimed === 'string' && claimed.length > 0 && claimed !== origin) {
    return openFailure(
      operation,
      'conflicting-origin',
      origin,
      generation,
      target
    )
  }

  if (operation === 'probe') {
    return probe(tabId, origin, generation, target, browser)
  }
  if (operation === 'inject') {
    return inject(tabId, origin, generation, target, browser)
  }
  return relay(tabId, origin, generation, target, request.message, browser)
}

function probe(
  tabId: number,
  origin: string,
  generation: number | undefined,
  target: string | undefined,
  browser: ExactDocumentBrowser
): Promise<ProbeDocumentResponse> {
  if (generation === undefined) {
    return Promise.resolve(
      openFailure('probe', 'invalid-request', origin, undefined, target)
    )
  }
  return browser
    .probe(tabId)
    .then((frames): ProbeDocumentResponse => ({
      ok: true,
      operation: 'probe',
      originatingDocumentId: origin,
      generation,
      frames,
    }))
    .catch((): ProbeDocumentResponse => ({
      ok: false,
      operation: 'probe',
      reason: 'probe-rejected',
      originatingDocumentId: origin,
      generation,
      ...whenTarget(target),
    }))
}

function inject(
  tabId: number,
  origin: string,
  generation: number | undefined,
  target: string | undefined,
  browser: ExactDocumentBrowser
): Promise<InjectDocumentResponse> {
  if (generation === undefined || target === undefined) {
    return Promise.resolve(
      openFailure('inject', 'invalid-request', origin, generation, target)
    )
  }
  const binding = {
    originatingDocumentId: origin,
    generation,
    targetDocumentId: target,
  }
  return browser
    .inject(tabId, target)
    .then((): InjectDocumentResponse => ({
      ok: true,
      operation: 'inject',
      ...binding,
    }))
    .catch((): InjectDocumentResponse => ({
      ok: false,
      operation: 'inject',
      reason: 'injection-failed',
      ...binding,
    }))
}

async function relay(
  tabId: number,
  origin: string,
  generation: number | undefined,
  target: string | undefined,
  message: unknown,
  browser: ExactDocumentBrowser
): Promise<RelayDocumentResponse> {
  const payload = recordMessage(message)
  if (generation === undefined || target === undefined || !payload) {
    return openFailure('relay', 'invalid-request', origin, generation, target)
  }
  const binding = {
    originatingDocumentId: origin,
    generation,
    targetDocumentId: target,
  }
  // sendMessage can throw before it returns a promise. await inside try
  // catches that throw and a later rejection, and keeps the correlation fields.
  try {
    const reply = await browser.relay(tabId, target, payload)
    return {
      ok: true,
      operation: 'relay',
      ...binding,
      reply,
    }
  } catch (error) {
    return {
      ok: false,
      operation: 'relay',
      reason: isNoReceiverError(error) ? 'no-receiver' : 'relay-failed',
      ...binding,
    }
  }
}
