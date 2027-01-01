import { EnableFailedError, type EnableFailureReason } from '@/lib/enableOutcome'
import {
  createArticleChoice,
  createArticlePickSession,
} from '@/lib/articleChoice'
import {
  articleChoiceReport,
  type ArticleChoiceReport,
} from '@/lib/articleChoiceShare'
import { resolveLookupArea } from '@/lib/lookupArea'
import { lookupAreaOptions, type SiteAdapter } from '@/lib/siteAdapters'
import { loadReadability } from './loadReadability'
import {
  articleSelector,
  isPickable,
  startArticlePicker,
  showArticleChoiceNotice,
} from './articlePicker'

function localArticleChoice(
  doc: Document,
  storage: Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'>
) {
  const key = `articleChoice:${doc.location.hostname}`
  return createArticleChoice<Element>({
    read: async () => {
      const value = (await storage.get(key))?.[key]
      return typeof value === 'string' && value.length > 0 ? value : null
    },
    write: async selector => {
      if (selector === null) await storage.remove(key)
      else await storage.set({ [key]: selector })
    },
    resolve: selector => {
      try {
        return Array.from(doc.querySelectorAll(selector))
      } catch {
        return []
      }
    },
    selectorFor: articleSelector,
    isEligible: isPickable,
  })
}

// Owns the browser-side lifetime of a choice. The content script supplies
// the existing learning-mode flow; picker and storage details stay here.
export function createPageArticleChoice(deps: {
  document: Document
  storage: Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'>
  available: () => boolean
  /** Tags an element inside a shadow root with the ENX theme (ADR-087). */
  themeTrack: (element: HTMLElement) => void
  mode: Parameters<typeof createArticlePickSession<Element>>[0]['mode'] & {
    abandon?: () => void
  }
  share: {
    enabled: () => Promise<boolean>
    adapter: () => SiteAdapter
    send: (
      report: ArticleChoiceReport
    ) => Promise<{ success?: boolean } | undefined>
  }
}) {
  const choice = localArticleChoice(deps.document, deps.storage)
  let error: string | undefined
  let errorReason: EnableFailureReason | undefined
  const ready = choice.load().catch(() => {
    error =
      "Couldn't read your saved article choice. Using automatic detection."
  })
  // Detection runs at confirmation, before learning mode touches the page.
  // A failed send is dropped: the choice is applied either way.
  const share = async () => {
    const adapter = deps.share.adapter()
    const report = articleChoiceReport({
      url: deps.document.location.href,
      adapter: adapter.name,
      selector: choice.selector(),
      detected: await resolveLookupArea(lookupAreaOptions(adapter), {
        loadReadability,
      }),
    })
    if (!report || !(await deps.share.enabled())) return
    const response = await deps.share.send(report)
    if (!response?.success) throw new Error('refused')
  }
  const session = createArticlePickSession({
    mode: deps.mode,
    confirm: async (node: Element) => {
      await choice.confirm(node)
      share().catch(() => console.warn('[ENX] article choice was not shared'))
    },
    useAutomatic: choice.useAutomatic,
  })
  let stopPicker: (() => void) | null = null
  let clearNotice: (() => void) | null = null
  let busy = false
  let operation = 0
  const current = () => (deps.available() ? choice.current() : null)
  const abandon = () => {
    operation++
    busy = false
    error = undefined
    errorReason = undefined
    stopPicker?.()
    stopPicker = null
    session.abandon()
    deps.mode.abandon?.()
    clearNotice?.()
    clearNotice = null
  }
  const finish = async (action: () => Promise<void>, confirmed = false) => {
    const pending = ++operation
    busy = true
    stopPicker?.()
    stopPicker = null
    error = undefined
    errorReason = undefined
    clearNotice?.()
    try {
      await action()
      if (pending !== operation) return
      if (confirmed) {
        const message = choice.current().saved
          ? 'Your article choice is remembered for this site.'
          : 'This page only: your choice cannot be remembered or applied to other pages. Reloading restores automatic detection.'
        clearNotice = showArticleChoiceNotice(
          deps.document,
          message,
          false,
          deps.themeTrack
        )
      }
    } catch (cause) {
      if (pending !== operation) return
      error =
        cause instanceof Error
          ? cause.message
          : "Couldn't apply your article choice."
      errorReason = cause instanceof EnableFailedError ? cause.reason : undefined
      await session.cancel().catch(() => {})
      if (pending === operation)
        clearNotice = showArticleChoiceNotice(
          deps.document,
          error,
          true,
          deps.themeTrack
        )
    } finally {
      if (pending === operation) busy = false
    }
  }
  const unavailable = (): {
    success: boolean
    error: string | undefined
    reason?: EnableFailureReason
  } => ({
    success: false,
    error: busy
      ? 'Please wait for your article choice to finish applying.'
      : 'Article selection is not available on this page.',
  })
  // Capture the operation before the saved-choice read. begin() pauses the
  // previous learning session and remembers whether a resume is appropriate.
  const prepare = async () => {
    if (busy || !deps.available()) return null
    const pending = ++operation
    session.begin()
    await ready
    return pending
  }
  const canContinue = (pending: number | null) => {
    if (pending !== operation) return false
    if (deps.available()) return true
    abandon()
    return false
  }
  return {
    ready,
    current,
    abandon,
    async status() {
      await ready
      const state = current()
      return {
        success: true,
        available: deps.available(),
        picking: stopPicker !== null || busy,
        error,
        choice: state && {
          source: state.source,
          saved: state.saved,
          missed: state.missed,
        },
      }
    },
    async start() {
      const pending = await prepare()
      if (!canContinue(pending)) return unavailable()
      try {
        if (!stopPicker) {
          error = undefined
          clearNotice?.()
          stopPicker = startArticlePicker({
            document: deps.document,
            themeTrack: deps.themeTrack,
            confirm: node => {
              void finish(() => session.confirm(node), true)
            },
            cancel: () => {
              void finish(() => session.cancel())
            },
          })
        }
        return { success: true }
      } catch (cause) {
        await finish(() => session.cancel())
        return {
          success: false,
          error:
            cause instanceof Error
              ? cause.message
              : "Couldn't start article selection.",
        }
      }
    },
    async useAutomatic() {
      const pending = await prepare()
      if (!canContinue(pending)) return unavailable()
      await finish(() => session.useAutomatic())
      return { success: !error, error, reason: errorReason }
    },
  }
}
