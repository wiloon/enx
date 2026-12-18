import { manifestContentScriptFiles } from '@/lib/enableLearningMode'
import {
  DOCUMENT_DISCOVERY_MARKER,
  readDocumentDiscoveryMarker,
  type DiscoveredFrame,
} from '@/lib/documentDiscovery'
import type {
  ExactDocumentOperation,
  ExactDocumentResponse,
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

export interface ExactDocumentBrowser {
  probe(tabId: number): Promise<DiscoveredFrame[]>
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
        ? (row.result as { token?: unknown; url?: unknown })
        : undefined
    frames.push({
      documentId: row.documentId,
      frameId: row.frameId,
      token: typeof value?.token === 'string' ? value.token : null,
      url: typeof value?.url === 'string' ? value.url : '',
    })
  }
  return frames
}

export function chromeExactDocumentBrowser(): ExactDocumentBrowser {
  return {
    async probe(tabId) {
      return framesFromProbe(
        await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          func: readDocumentDiscoveryMarker,
          args: [DOCUMENT_DISCOVERY_MARKER],
        })
      )
    },
    async inject(tabId, documentId) {
      await chrome.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        files: manifestContentScriptFiles(),
      })
    },
    relay(tabId, documentId, message) {
      return chrome.tabs.sendMessage(tabId, message, { documentId })
    },
  }
}

function bound(
  operation: ExactDocumentOperation,
  ok: boolean,
  origin: string,
  generation: number | undefined,
  extra: Partial<ExactDocumentResponse> = {}
): ExactDocumentResponse {
  return {
    ok,
    operation,
    originatingDocumentId: origin,
    ...(generation === undefined ? {} : { generation }),
    ...extra,
  }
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
  const known = {
    ...(generation === undefined ? {} : { generation }),
    ...(target === undefined ? {} : { targetDocumentId: target }),
  }
  const tabId = senderTabId(sender.tab?.id)
  const origin = sender.documentId
  if (
    tabId === undefined ||
    sender.frameId !== 0 ||
    typeof origin !== 'string' ||
    origin.length === 0
  ) {
    return { ok: false, operation, reason: 'invalid-sender', ...known }
  }

  const claimed = request.originatingDocumentId
  if (typeof claimed === 'string' && claimed.length > 0 && claimed !== origin) {
    return bound(operation, false, origin, generation, {
      reason: 'conflicting-origin',
      ...(target === undefined ? {} : { targetDocumentId: target }),
    })
  }

  if (operation === 'probe') {
    if (generation === undefined)
      return bound(operation, false, origin, undefined, {
        reason: 'invalid-request',
        ...(target === undefined ? {} : { targetDocumentId: target }),
      })
    try {
      return bound(operation, true, origin, generation, {
        frames: await browser.probe(tabId),
      })
    } catch {
      return bound(operation, false, origin, generation, {
        reason: 'probe-rejected',
        ...(target === undefined ? {} : { targetDocumentId: target }),
      })
    }
  }

  if (generation === undefined || target === undefined) {
    return bound(operation, false, origin, generation, {
      reason: 'invalid-request',
      ...(target === undefined ? {} : { targetDocumentId: target }),
    })
  }
  if (operation === 'relay') {
    const message = recordMessage(request.message)
    if (!message) {
      return bound(operation, false, origin, generation, {
        reason: 'invalid-request',
        targetDocumentId: target,
      })
    }
    try {
      return bound(operation, true, origin, generation, {
        targetDocumentId: target,
        reply: await browser.relay(tabId, target, message),
      })
    } catch {
      return bound(operation, false, origin, generation, {
        reason: 'relay-failed',
        targetDocumentId: target,
      })
    }
  }

  try {
    await browser.inject(tabId, target)
    return bound(operation, true, origin, generation, {
      targetDocumentId: target,
    })
  } catch {
    return bound(operation, false, origin, generation, {
      reason: 'injection-failed',
      targetDocumentId: target,
    })
  }
}
