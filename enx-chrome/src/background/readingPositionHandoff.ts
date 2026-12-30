// ADR-175: a resume offer belongs to one document and account.
import { savedPageKey } from '@/lib/savedPagesStore'
import { standardEbooksChapterBook } from '@/lib/siteAdapters'
import { checkAnchor, sameReadingAnchor, type ReadingAnchor } from '@/lib/readingPositions'
import type { ResumeOpenResult } from '@/lib/readingPositionResume'
import type { createReadingPositionApi } from './readingPositionApi'

type ReadingDocument = { url: string; bookKey: string; tabId: number; documentId: string }
type Offer = {
  token: string
  owner: string
  from: ReadingDocument
  anchor: ReadingAnchor
  navigating: boolean
}

const chapterBook = (url: string) => standardEbooksChapterBook(new URL(url))

export function createReadingPositionHandoff(deps: {
  account(): { subject(): Promise<string | null>; current(): boolean }
  open: ReturnType<typeof createReadingPositionApi>['resume']
  liveDocument(tabId: number): Promise<{ bookKey: string; sourceUrl: string; documentId: string } | null>
  topFrameTabId(sender: chrome.runtime.MessageSender): number | undefined
}) {
  const prefix = 'readingPositionHandoff:'
  const storage = () => chrome.storage.session
  const key = (tabId: number) => prefix + tabId
  const read = async (tabId: number): Promise<Offer | undefined> =>
    (await storage().get(key(tabId)))?.[key(tabId)] as Offer | undefined
  const remove = (tabId: number) => storage().remove(key(tabId))
  const put = (offer: Offer) => storage().set({ [key(offer.from.tabId)]: offer })
  let tail: Promise<unknown> = Promise.resolve()
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run)
    tail = result.catch(() => {})
    return result
  }

  const pending = new Map<number, ReadingDocument>()
  const unavailable = { ok: false, code: 'signed-out' } as const
  const missing = { ok: true, position: null } as const
  const refused = { ok: false } as const

  const source = (sender: chrome.runtime.MessageSender): Omit<ReadingDocument, 'bookKey'> | null => {
    const tabId = deps.topFrameTabId(sender)
    const url = savedPageKey(sender.url)
    if (!url || tabId === undefined || !sender.documentId ||
        (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return null
    if (sender.tab?.url && savedPageKey(sender.tab.url) !== url) return null
    return { url, tabId, documentId: sender.documentId }
  }

  const isLive = async (from: ReadingDocument) => {
    const live = await deps.liveDocument(from.tabId).catch(() => null)
    return live?.documentId === from.documentId &&
      live.bookKey === from.bookKey && live.sourceUrl === from.url
  }

  const open = async (
    bookKey: string,
    expectedOwner: string,
    sender: chrome.runtime.MessageSender
  ): Promise<ResumeOpenResult> => {
    const account = deps.account()
    const owner = await account.subject()
    if (!owner || owner !== expectedOwner || !account.current()) return unavailable
    const page = source(sender)
    if (!page) return missing
    const from = { ...page, bookKey }
    const current = () => account.current() && pending.get(from.tabId) === from
    try {
      const arrival = await serial(async () => {
        if (!account.current()) return unavailable
        const previous = await read(from.tabId)
        if (previous?.navigating && from.documentId === previous.from.documentId) return missing
        if (previous) await remove(from.tabId)
        if (!account.current()) return unavailable
        const chapterKey = chapterBook(from.url)
        if (chapterKey && chapterKey !== bookKey) return missing
        if (previous?.navigating && previous.owner === owner &&
            from.bookKey === previous.from.bookKey && from.url === previous.anchor.sourceUrl) {
          return { ok: true, position: previous.anchor, reveal: true } as const
        }
        pending.set(from.tabId, from)
      })
      if (arrival) return account.current() ? arrival : unavailable

      const result = await deps.open({ owner, current }, bookKey)
      if (!current()) return unavailable
      if (!result.ok || !result.position) return result
      const anchor = result.position
      const chapter = Boolean(chapterBook(from.url) && anchor.sourceUrl !== from.url)
      if (chapter && chapterBook(anchor.sourceUrl) !== bookKey) return missing
      if (!(await isLive(from))) return missing
      return await serial(async () => {
        if (!current()) return unavailable
        const token = crypto.randomUUID()
        await put({ token, owner, from, anchor, navigating: false })
        if (current()) return { ...result, offer: token, chapter }
        await remove(from.tabId)
        return unavailable
      })
    } finally {
      if (pending.get(from.tabId) === from) pending.delete(from.tabId)
    }
  }

  const resume = async (token: unknown, sender: chrome.runtime.MessageSender) => {
    const page = source(sender)
    if (!page) return refused
    const account = deps.account()
    const owner = await account.subject()
    if (!owner || !account.current()) return refused
    const offer = await serial(async () => {
      const saved = await read(page.tabId)
      if (!saved || saved.navigating || token !== saved.token ||
          saved.from.documentId !== page.documentId || saved.from.url !== page.url) return
      await remove(page.tabId)
      if (account.current() && owner === saved.owner) {
        pending.set(page.tabId, saved.from)
        return saved
      }
    })
    if (!offer) return refused
    const { from, anchor } = offer
    const current = () => account.current() && pending.get(from.tabId) === from
    try {
      const latest = await deps.open({ owner, current }, from.bookKey)
      const displayed = checkAnchor(from.bookKey, anchor)
      if (!current() || !latest.ok || !latest.position || !displayed.ok ||
          !sameReadingAnchor(latest.position, displayed.anchor)) return refused
      if (!chapterBook(from.url) || from.url === anchor.sourceUrl) return { ok: true }

      return await serial(async () => {
        if (!current()) return refused
        try {
          await put({ ...offer, navigating: true })
          if (await isLive(from) && current()) {
            await chrome.tabs.update(from.tabId, { url: anchor.sourceUrl })
            if (account.current()) return { ok: true }
          }
        } catch {
          // A failed navigation leaves no intent for a later visit.
        }
        await remove(from.tabId)
        return refused
      })
    } finally {
      if (pending.get(from.tabId) === from) pending.delete(from.tabId)
    }
  }

  const documentChanged = (tabId: number, url: string | undefined, loading: boolean) => {
    const next = savedPageKey(url)
    const superseded = (expected: string | undefined) => Boolean(url && next !== expected)
    const cancelPending = () => {
      if (loading || superseded(pending.get(tabId)?.url)) pending.delete(tabId)
    }
    // Fence network replies now, then fence any request admitted by a queued mutation.
    cancelPending()
    return serial(async () => {
      cancelPending()
      const offer = await read(tabId)
      if (!offer) return
      const expected = offer.navigating ? offer.anchor.sourceUrl : offer.from.url
      if (superseded(expected) || (loading && !offer.navigating)) await remove(tabId)
    })
  }

  return {
    open,
    resume,
    clearTab: (tabId: number) => {
      pending.delete(tabId)
      return serial(() => remove(tabId))
    },
    clearFailed: (sender: chrome.runtime.MessageSender) => {
      const from = source(sender)
      if (!from) return
      return serial(async () => {
        const offer = await read(from.tabId)
        if (offer?.navigating && offer.anchor.sourceUrl === from.url &&
            offer.from.documentId !== from.documentId) await remove(from.tabId)
      })
    },
    documentChanged,
    clearAccount: () => {
      pending.clear()
      return serial(async () => {
        const keys = (await storage().getKeys()).filter(k => k.startsWith(prefix))
        if (keys.length) await storage().remove(keys)
      })
    },
  }
}
