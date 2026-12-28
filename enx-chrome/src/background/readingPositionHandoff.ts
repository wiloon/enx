// ADR-082: a chapter prompt and its navigation belong to one tab and account.
import { savedPageKey } from '@/lib/savedPagesStore'
import { standardEbooksChapterBook } from '@/lib/siteAdapters'
import { checkAnchor, sameReadingAnchor, type ReadingAnchor } from '@/lib/readingPositions'
import type { ResumeOpenResult } from '@/lib/readingPositionResume'
import type { OpenResult, ReadingPositionWriter } from '@/lib/readingPositionWriter'

type Chapter = { url: string; bookKey: string }
type ChapterDocument = Chapter & { tabId: number; documentId: string }
type Offer = {
  token: string
  owner: string
  from: ChapterDocument
  anchor: ReadingAnchor
  navigating: boolean
}

const chapter = (raw: string | undefined): Chapter | null => {
  const url = savedPageKey(raw)
  const bookKey = url && standardEbooksChapterBook(new URL(url))
  return url && bookKey ? { url, bookKey } : null
}

export function createReadingPositionHandoff(deps: {
  account(): { subject(): Promise<string | null>; current(): boolean }
  openOrdinary(bookKey: unknown): Promise<OpenResult>
  open: ReadingPositionWriter['openForUser']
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

  const source = (sender: chrome.runtime.MessageSender): ChapterDocument | null => {
    const tabId = deps.topFrameTabId(sender)
    const page = chapter(sender.url)
    if (!page || tabId === undefined || !sender.documentId ||
        (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return null
    if (sender.tab?.url && savedPageKey(sender.tab.url) !== page.url) return null
    return { ...page, tabId, documentId: sender.documentId }
  }

  const open = async (bookKey: unknown, sender: chrome.runtime.MessageSender): Promise<ResumeOpenResult> => {
    const from = source(sender)
    if (!from) {
      const tabId = deps.topFrameTabId(sender)
      if (tabId !== undefined && sender.url && sender.documentId) {
        await changedUrl(tabId, sender.url)
      }
      return deps.openOrdinary(bookKey)
    }
    const account = deps.account()
    const owner = await account.subject()
    const readPosition = async () => {
      const result = await deps.open(bookKey, owner)
      return account.current() ? result : { ok: false, code: 'signed-out' } as const
    }
    return serial(async () => {
      const previous = await read(from.tabId)
      if (previous?.navigating && from.documentId === previous.from.documentId) {
        return { ok: true, position: null }
      }
      if (previous) await remove(from.tabId)
      if (!owner || !account.current()) return { ok: false, code: 'signed-out' }
      if (bookKey !== from.bookKey) return { ok: true, position: null }
      if (previous?.navigating && previous.owner === owner &&
          from.documentId !== previous.from.documentId &&
          from.bookKey === previous.from.bookKey && from.url === previous.anchor.sourceUrl) {
        return { ok: true, position: previous.anchor, reveal: true }
      }

      const result = await readPosition()
      if (!result.ok || !result.position) return result
      const checked = checkAnchor(bookKey, result.position)
      if (!checked.ok || chapter(checked.anchor.sourceUrl)?.bookKey !== from.bookKey) {
        return { ok: true, position: null }
      }
      if (checked.anchor.sourceUrl === from.url) return result
      const token = crypto.randomUUID()
      await put({ token, owner, from, anchor: checked.anchor, navigating: false })
      if (account.current()) return { ...result, offer: token }
      await remove(from.tabId)
      return { ok: false, code: 'signed-out' }
    })
  }

  const resume = async (token: unknown, sender: chrome.runtime.MessageSender) => {
    const from = source(sender)
    if (!from) return { ok: false }
    const account = deps.account()
    const owner = await account.subject()
    return serial(async () => {
      const offer = await read(from.tabId)
      if (!offer || offer.navigating) return { ok: false }
      await remove(from.tabId)
      if (!owner || !account.current() || owner !== offer.owner ||
          token !== offer.token || from.documentId !== offer.from.documentId ||
          from.url !== offer.from.url || from.bookKey !== offer.from.bookKey) return { ok: false }
      const latest = await deps.open(from.bookKey, owner)
      const displayed = checkAnchor(from.bookKey, offer.anchor)
      const saved = latest.ok && checkAnchor(from.bookKey, latest.position)
      if (!account.current() || !displayed.ok || !saved || !saved.ok ||
          !sameReadingAnchor(saved.anchor, displayed.anchor)) return { ok: false }
      try {
        await put({ ...offer, navigating: true })
        if (account.current()) {
          await chrome.tabs.update(from.tabId, { url: offer.anchor.sourceUrl })
          if (account.current()) return { ok: true }
        }
      } catch {
        // A failed navigation leaves no intent for a later visit.
      }
      await remove(from.tabId)
      return { ok: false }
    })
  }

  const changedUrl = (tabId: number, url: string) => serial(async () => {
    const offer = await read(tabId)
    const expected = offer?.navigating ? offer.anchor.sourceUrl : offer?.from.url
    if (offer && savedPageKey(url) !== expected) await remove(tabId)
  })

  return {
    open,
    resume,
    clearTab: (tabId: number) => serial(() => remove(tabId)),
    clearFailed: (sender: chrome.runtime.MessageSender) => {
      const from = source(sender)
      if (!from) return
      return serial(async () => {
        const offer = await read(from.tabId)
        if (offer?.navigating && offer.anchor.sourceUrl === from.url &&
            offer.from.documentId !== from.documentId) await remove(from.tabId)
      })
    },
    changedUrl,
    clearAccount: () => serial(async () => {
      const keys = (await storage().getKeys()).filter(k => k.startsWith(prefix))
      if (keys.length) await storage().remove(keys)
    }),
  }
}
