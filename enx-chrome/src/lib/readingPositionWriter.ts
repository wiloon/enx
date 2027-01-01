// Coalesces automatic reading positions per session and book before writing
// them to the server (ADR-175).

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

  const flushOne = (id: string) => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    clearTimeout(entry.timer)
    const write = (async (): Promise<WriteResult> => {
      if (!entry.account.current()) return { ok: false, code: 'signed-out' }
      const result = await deps
        .put(entry.account, entry.bookKey, entry.anchor)
        .catch((): WriteResult => ({ ok: false, code: 'write-failed' }))
      return entry.account.current() ? result : { ok: false, code: 'signed-out' }
    })()
    inFlight.set(write, entry.account.positionSession)
    void write.then(result => {
      entry.waiters.forEach(resolve => resolve(result))
      inFlight.delete(write)
    })
    return write
  }

  // Settles once the action is pending or refused, which is what a flush waits for.
  const receive = async (
    account: RecordingAccount,
    bookKey: unknown,
    rawAnchor: unknown,
    reply: (result: WriteResult) => void
  ) => {
    if (!account.current() || (await account.subject()) !== account.owner || !account.current())
      return reply({ ok: false, code: 'signed-out' })
    const checked = checkAnchor(bookKey, rawAnchor)
    if (!checked.ok) return reply(checked)
    const id = `${account.positionSession}\n${bookKey as string}`
    const entry = pending.get(id)
    if (entry) clearTimeout(entry.timer)
    const anchor =
      entry && entry.anchor.occurredAt > checked.anchor.occurredAt
        ? entry.anchor
        : checked.anchor
    pending.set(id, {
      account,
      bookKey: bookKey as string,
      anchor,
      waiters: [...(entry?.waiters ?? []), reply],
      timer: setTimeout(() => void flushOne(id), WRITE_DEBOUNCE_MS),
    })
  }

  const record = (account: RecordingAccount, bookKey: unknown, rawAnchor: unknown) =>
    new Promise<WriteResult>(reply => {
      const receipt = receive(account, bookKey, rawAnchor, reply).catch(() =>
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
