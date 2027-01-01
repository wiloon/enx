// Writes reading positions to the server (ADR-175), coalescing automatic
// actions per session and book.

import {
  checkAnchor,
  type AnchorRejection,
  type ReadingAnchor,
} from '@/lib/readingPositions'

export const WRITE_DEBOUNCE_MS = 2000

export interface ReadingPositionWriterDeps {
  put: (account: RecordingAccount, bookKey: string, anchor: ReadingAnchor) => Promise<WriteResult>
}

export type WriteFailure =
  AnchorRejection | 'disabled' | 'signed-out' | 'write-failed'
export type WriteResult = { ok: true } | { ok: false; code: WriteFailure }

interface AccountFence {
  subject: () => Promise<string | null>
  current: () => boolean
}

interface RecordingAccount extends AccountFence {
  owner: string
  positionSession: string
}

interface Pending {
  account: RecordingAccount
  bookKey: string
  anchor: ReadingAnchor
  timer: ReturnType<typeof setTimeout>
  waiters: ((result: WriteResult) => void)[]
}

export function createReadingPositionWriter(deps: ReadingPositionWriterDeps) {
  const pending = new Map<string, Pending>()
  // Actions still finding out their user; a flush waits for them.
  const receiving = new Map<Promise<unknown>, string>()
  const inFlight = new Map<Promise<WriteResult>, string>()

  const writePosition = (account: RecordingAccount, bookKey: string, anchor: ReadingAnchor) => {
    const write = (async (): Promise<WriteResult> => {
      if (!account.current()) return { ok: false, code: 'signed-out' }
      let result: WriteResult
      try {
        result = await deps.put(account, bookKey, anchor)
      } catch {
        result = { ok: false, code: 'write-failed' }
      }
      return account.current() ? result : { ok: false, code: 'signed-out' }
    })()
    inFlight.set(write, account.positionSession)
    void write.then(() => inFlight.delete(write))
    return write
  }

  const flushOne = (id: string) => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    clearTimeout(entry.timer)
    const write = writePosition(entry.account, entry.bookKey, entry.anchor)
    void write.then(result => entry.waiters.forEach(resolve => resolve(result)))
    return write
  }

  // A flush waits for admission before collecting pending and in-flight writes.
  const receive = async (
    account: RecordingAccount,
    bookKey: unknown,
    rawAnchor: unknown,
    reply: (result: WriteResult) => void,
    mode: 'debounced' | 'immediate'
  ) => {
    if (!account.current() || (await account.subject()) !== account.owner || !account.current())
      return reply({ ok: false, code: 'signed-out' })
    const checked = checkAnchor(bookKey, rawAnchor)
    if (!checked.ok) return reply(checked)
    const book = bookKey as string
    if (mode === 'immediate') {
      void writePosition(account, book, checked.anchor).then(reply)
      return
    }
    const id = `${account.positionSession}\n${book}`
    const entry = pending.get(id)
    if (entry) clearTimeout(entry.timer)
    const anchor =
      entry && entry.anchor.occurredAt > checked.anchor.occurredAt
        ? entry.anchor
        : checked.anchor
    pending.set(id, {
      account,
      bookKey: book,
      anchor,
      waiters: [...(entry?.waiters ?? []), reply],
      timer: setTimeout(() => void flushOne(id), WRITE_DEBOUNCE_MS),
    })
  }

  const record = (
    account: RecordingAccount,
    bookKey: unknown,
    rawAnchor: unknown,
    mode: 'debounced' | 'immediate' = 'debounced'
  ) =>
    new Promise<WriteResult>(reply => {
      const receipt = receive(account, bookKey, rawAnchor, reply, mode).catch(() =>
        reply({ ok: false, code: account.current() ? 'write-failed' : 'signed-out' })
      )
      receiving.set(receipt, account.positionSession)
      void receipt.finally(() => receiving.delete(receipt))
    })

  /** Writes everything pending now, e.g. when a tab hides or unloads. */
  const flush = async (
    positionSession: string,
    confirm: () => Promise<boolean>
  ): Promise<WriteResult> => {
    const forSession = <T>(operations: Map<T, string>) =>
      [...operations].flatMap(([operation, session]) => session === positionSession ? [operation] : [])
    const writes = new Set(forSession(inFlight))
    if (!await confirm()) return { ok: false, code: 'signed-out' }
    await Promise.allSettled(forSession(receiving))
    for (const write of forSession(inFlight)) writes.add(write)
    for (const [id, entry] of pending) {
      if (entry.account.positionSession !== positionSession) continue
      const write = flushOne(id)
      if (write) writes.add(write)
    }
    const results = await Promise.all(writes)
    return (
      results.find(result => !result.ok) ?? { ok: true as const }
    )
  }

  return { record, flush }
}

export type ReadingPositionWriter = ReturnType<
  typeof createReadingPositionWriter
>
