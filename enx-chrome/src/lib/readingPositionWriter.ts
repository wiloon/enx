// Coalesces automatic reading positions per session and book (ADR-082/175).
// Legacy reads and pin mutations still use the local book records.

import {
  FEATURE_BUDGET_BYTES,
  SHARED_QUOTA_BYTES,
  STORAGE_PREFIX,
  checkAnchor,
  readUserBooks,
  storageKeyFor,
  storedBytes,
  withOpened,
  withPosition,
  type AnchorRejection,
  type ReadingAnchor,
  type UserBooks,
} from '@/lib/readingPositions'

export const WRITE_DEBOUNCE_MS = 2000

export interface ReadingPositionStorage {
  get: (key: string) => Promise<unknown>
  set: (key: string, value: unknown) => Promise<void>
  keys: () => Promise<string[]>
  /** Bytes in use for these keys, or for everything with null. */
  bytesInUse: (keys: string[] | null) => Promise<number>
}

export interface ReadingPositionWriterDeps {
  storage: ReadingPositionStorage
  put: (account: RecordingAccount, bookKey: string, anchor: ReadingAnchor) => Promise<WriteResult>
  now?: () => number
}

export type WriteFailure =
  AnchorRejection | 'disabled' | 'signed-out' | 'storage-full' | 'write-failed'

type Failure<Code extends string> = { ok: false; code: Code }
export type WriteResult = { ok: true } | Failure<WriteFailure>
type PinFailure = WriteFailure | 'unavailable'
export type UnpinResult = { ok: true } | Failure<PinFailure>
export type PinResult =
  { ok: true; pinId: string } | Failure<PinFailure | 'pin-limit'>

interface AccountFence {
  subject: () => Promise<string | null>
  current: () => boolean
}

interface RecordingAccount extends AccountFence {
  owner: string
  positionSession: string
}

export type OpenResult =
  | { ok: true; position: ReadingAnchor | null }
  | { ok: false; code: 'disabled' | 'signed-out' }

interface Pending {
  account: RecordingAccount
  bookKey: string
  anchor: ReadingAnchor
  timer: ReturnType<typeof setTimeout>
  waiters: ((result: WriteResult) => void)[]
}

export function createReadingPositionWriter(deps: ReadingPositionWriterDeps) {
  const { storage } = deps
  const now = deps.now ?? Date.now
  const pending = new Map<string, Pending>()
  // Actions still finding out their user; a flush waits for them.
  const receiving = new Map<Promise<unknown>, string>()
  const inFlight = new Map<Promise<WriteResult>, string>()
  let queue: Promise<unknown> = Promise.resolve()

  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task)
    queue = run.catch(() => {})
    return run
  }

  const readBooks = async (userId: string) =>
    readUserBooks(await storage.get(storageKeyFor(userId)))

  const fitsBudget = async (key: string, next: UserBooks) => {
    const growth = storedBytes(key, next) - (await storage.bytesInUse([key]))
    const featureKeys = (await storage.keys()).filter(k =>
      k.startsWith(STORAGE_PREFIX)
    )
    return (
      (await storage.bytesInUse(featureKeys)) + growth <=
        FEATURE_BUDGET_BYTES &&
      (await storage.bytesInUse(null)) + growth <= SHARED_QUOTA_BYTES
    )
  }

  const mutate = <Result extends { ok: true } | Failure<string>>(
    userId: string,
    update: (books: UserBooks) => { next?: UserBooks; result: Result },
    account?: AccountFence
  ): Promise<
    Result | Failure<'storage-full' | 'write-failed' | 'signed-out'>
  > =>
    serialized(async () => {
      const key = storageKeyFor(userId)
      try {
        const { next, result } = update(await readBooks(userId))
        if (!next) return result
        if (!(await fitsBudget(key, next))) {
          console.warn('Reading position not saved: storage-full')
          return { ok: false, code: 'storage-full' }
        }
        if (
          account &&
          ((await account.subject()) !== userId || !account.current())
        ) {
          return { ok: false, code: 'signed-out' }
        }
        await storage.set(key, next)
        return result
      } catch {
        console.warn('Reading position not saved: write-failed')
        return { ok: false, code: 'write-failed' }
      }
    })

  const pin = (
    userId: string,
    bookKey: string,
    anchor: ReadingAnchor,
    id: string,
    account: AccountFence,
    opts: { updatePosition?: boolean } = {}
  ) =>
    mutate<PinResult>(
      userId,
      books => {
        const book = books.books[bookKey]
        const pins = book?.pins ?? []
        if (pins.length >= 100)
          return { result: { ok: false, code: 'pin-limit' } }
        const next = opts.updatePosition
          ? withPosition(books, bookKey, anchor, now(), false)
          : {
              books: {
                ...books.books,
                [bookKey]: { ...book, touchedAt: book?.touchedAt ?? now() },
              },
            }
        if (!next.books[bookKey])
          return { result: { ok: false, code: 'write-failed' } }
        next.books[bookKey].pins = [...pins, { id, anchor }]
        return { next, result: { ok: true, pinId: id } }
      },
      account
    )

  const unpin = (
    userId: string,
    bookKey: string,
    id: string,
    account: AccountFence,
    opts: { touchRecency?: boolean } = {}
  ) =>
    mutate<UnpinResult>(
      userId,
      current => {
        const next = opts.touchRecency
          ? withOpened(current, bookKey, now())
          : current.books[bookKey]
            ? {
                books: {
                  ...current.books,
                  [bookKey]: { ...current.books[bookKey] },
                },
              }
            : null
        const pins = next?.books[bookKey].pins
        if (!next || !pins?.some(pin => pin.id === id)) {
          return { result: { ok: false, code: 'unavailable' } }
        }
        next.books[bookKey].pins = pins.filter(pin => pin.id !== id)
        return { next, result: { ok: true } }
      },
      account
    )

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

  /**
   * The book's position for the signed-in user. Opening a book with a
   * position makes it the most recent; a miss creates nothing.
   */
  const openForUser = async (bookKey: unknown, userId: string | null): Promise<OpenResult> => {
    if (!userId) return { ok: false, code: 'signed-out' }
    if (typeof bookKey !== 'string') return { ok: true, position: null }
    return serialized(async () => {
      const books = await readBooks(userId)
      if (!books.books[bookKey]?.position) return { ok: true, position: null }
      const opened = withOpened(books, bookKey, now())
      if (!opened) return { ok: true, position: null }
      try {
        await storage.set(storageKeyFor(userId), opened)
      } catch {
        console.warn('Reading position recency not saved: write-failed')
      }
      return { ok: true, position: opened.books[bookKey].position ?? null }
    })
  }

  const readBook = async (bookKey: string, userId: string) => {
    const books = (await readBooks(userId)).books
    return Object.hasOwn(books, bookKey) ? books[bookKey] : undefined
  }

  return { record, flush, openForUser, pin, unpin, readBook }
}

export type ReadingPositionWriter = ReturnType<
  typeof createReadingPositionWriter
>
