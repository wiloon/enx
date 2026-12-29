import { useEffect, useState } from 'react'
import { pinnedSentencesEnabled } from '@/config/pinnedSentences'
import { readingPositionsEnabled } from '@/config/readingPositions'
import { ACCOUNT_SESSION_OWNER_KEY } from '@/lib/accountSession'
import type {
  AuthSessionUpdatedMessage,
  BackgroundRequest,
  ReadingSnapshot,
} from '@/lib/messageContract'
import { sendToBackground } from '@/lib/messaging'
import { isAccountInvalidatedMessage } from '@/lib/panelAccountFence'
import { STORAGE_PREFIX, type ReadingAnchor } from '@/lib/readingPositions'

export function ReadingList({ tabId }: { tabId: number }) {
  const [snapshot, setSnapshot] = useState<ReadingSnapshot | null>(null)
  const enabled = readingPositionsEnabled() || pinnedSentencesEnabled()
  useEffect(() => {
    if (!enabled) return
    let generation = 0
    const clear = () => {
      generation++
      setSnapshot(null)
    }
    const refresh = async () => {
      const requested = ++generation
      const next = await Promise.resolve()
        .then(() => sendToBackground({ type: 'getReadingSnapshot' }))
        .catch(() => null)
      if (requested === generation) setSnapshot(next ?? null)
    }
    const updated: Parameters<typeof chrome.tabs.onUpdated.addListener>[0] = (
      id,
      change
    ) => {
      if (id !== tabId) return
      if (change.url || change.status === 'loading') clear()
      if (
        change.status === 'complete' ||
        (change.url && change.status !== 'loading')
      )
        void refresh()
    }
    const activated = (info: chrome.tabs.OnActivatedInfo) => {
      if (info.tabId === tabId) void refresh()
    }
    const message = (
      notice: AuthSessionUpdatedMessage | { type: string },
      sender: chrome.runtime.MessageSender
    ) => {
      if (isAccountInvalidatedMessage(notice)) clear()
      if (
        notice &&
        'action' in notice &&
        notice.action === 'authSessionUpdated' &&
        notice.session.isLoaded &&
        !notice.session.observationFailed
      ) {
        clear()
        if (notice.session.isSignedIn) void refresh()
      }
      if (
        notice &&
        'type' in notice &&
        notice.type === 'readingDocumentChanged' &&
        sender.tab?.id === tabId &&
        sender.frameId === 0
      ) {
        clear()
        void refresh()
      }
    }
    const changed = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'session' && changes[ACCOUNT_SESSION_OWNER_KEY]) {
        clear()
        if (changes[ACCOUNT_SESSION_OWNER_KEY].newValue) void refresh()
      }
      if (
        area === 'local' &&
        Object.keys(changes).some(key => key.startsWith(STORAGE_PREFIX))
      ) {
        void refresh()
      }
    }
    chrome.tabs.onUpdated.addListener(updated)
    chrome.tabs.onActivated.addListener(activated)
    chrome.runtime.onMessage.addListener(message)
    chrome.storage.onChanged.addListener(changed)
    void refresh()
    return () => {
      generation++
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onActivated.removeListener(activated)
      chrome.runtime.onMessage.removeListener(message)
      chrome.storage.onChanged.removeListener(changed)
    }
  }, [enabled, tabId])

  return (
    enabled &&
    snapshot && (
      <ReadingRows
        key={JSON.stringify([
          snapshot.owner,
          snapshot.documentId,
          snapshot.bookKey,
          snapshot.sourceUrl,
        ])}
        snapshot={snapshot}
      />
    )
  )
}

const actionStyle =
  'rounded px-2 py-1 text-brand hover:bg-brand-muted active:scale-95 focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50'
type ReadingAction = Extract<
  BackgroundRequest,
  { type: 'jumpToReadingAnchor' | 'unpinSentence' }
>

function ReadingRows({ snapshot }: { snapshot: ReadingSnapshot }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const { owner, bookKey } = snapshot
  const position = readingPositionsEnabled() ? snapshot.position : null
  const pins = pinnedSentencesEnabled() ? snapshot.pins : []
  const actOnRow = async (request: ReadingAction, failure: string) => {
    setPending(true)
    setError('')
    const reply = await sendToBackground(request).catch(() => null)
    if (
      !reply ||
      !('ok' in reply ? reply.ok : 'success' in reply && reply.success)
    )
      setError(failure)
    setPending(false)
  }
  const row = (anchor: ReadingAnchor, pinId?: string) => (
    <>
      <p className="break-words">{anchor.sentence}</p>
      <p className="break-all text-xs text-muted-foreground">
        {anchor.sourceUrl}
      </p>
      {anchor.sourceUrl === snapshot.sourceUrl && (
        <button
          type="button"
          className={actionStyle}
          disabled={pending}
          onClick={() =>
            void actOnRow(
              {
                type: 'jumpToReadingAnchor',
                owner,
                bookKey,
                documentId: snapshot.documentId,
                ...(pinId === undefined ? { position: anchor } : { pinId }),
              },
              'Could not jump to the sentence. Try again.'
            )
          }
        >
          {pinId === undefined ? 'Jump to reading position' : 'Jump to pin'}
        </button>
      )}
      {pinId !== undefined && (
        <button
          type="button"
          className={actionStyle}
          disabled={pending}
          onClick={() =>
            void actOnRow(
              { type: 'unpinSentence', owner, bookKey, pinId },
              'Could not unpin the sentence. Try again.'
            )
          }
        >
          Unpin
        </button>
      )}
    </>
  )
  if (!position && !pins.length) return null
  return (
    <section className="mx-4 mt-3 space-y-3 rounded-md border border-border p-3 text-sm">
      {position && (
        <div>
          <h2 className="font-medium text-brand">Reading position</h2>
          {row(position)}
        </div>
      )}
      {pins.length > 0 && (
        <div>
          <h2 className="font-medium text-brand">Pinned sentences</h2>
          <ul className="divide-y divide-border">
            {pins.map(({ id, anchor }) => (
              <li key={id} className="py-2">
                {row(anchor, id)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p role="status" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
