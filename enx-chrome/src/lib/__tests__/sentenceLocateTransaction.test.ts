import { createLocalSentenceLocate } from '@/content/localSentenceLocate'
import {
  createSentenceLocate,
  type LocateOperation,
  type LocateScope,
} from '@/lib/sentenceLocate'
import type { SentenceSource } from '@/types'

const source: SentenceSource = {
  owner: 'alice',
  bookKey: 'https://example.com/article',
  anchor: {
    sentence: 'Target.',
    before: 'First ',
    after: ' last',
    offset: 6,
    articleLength: 18,
    sourceUrl: 'https://example.com/article',
    title: '',
    occurredAt: 0,
  },
}

function fixture() {
  const root = document.createElement('article')
  root.textContent = 'First Target. last'
  document.body.replaceChildren(root)
  const scope: LocateScope = {
    document,
    navigationGeneration: 0,
    learningSession: {},
    accountGeneration: 0,
    subject: 'alice',
    url: source.bookKey + '?utm_source=test',
    highlightGeneration: 0,
  }
  let scroll = { x: 3, y: 8 }
  let highlight: Range | string | null = 'prior'
  const move = (operation: LocateOperation) =>
    operation.mutate(() => {
      scroll = { x: 30, y: 80 }
    })
  const deps = {
    scope: () => ({ ...scope }),
    roots: () => [root],
    snapshotScroll: jest.fn((_range: Range) => [{ target: window, ...scroll }]),
    reveal: jest.fn(
      async (
        _range: Range,
        operation: LocateOperation,
        _resolve: () => Range | null
      ) => move(operation)
    ),
    restore: jest.fn(
      async (
        saved: { target: Window | Element; x: number; y: number }[],
        operation: LocateOperation
      ) =>
        operation.mutate(() => {
          scroll = { x: saved[0].x, y: saved[0].y }
        })
    ),
    visible: jest.fn((_range: Range) => true),
    commitHighlight: jest.fn((range: Range) => {
      highlight = range
    }),
    timeoutMs: 50,
  }
  return {
    scope,
    root,
    deps,
    locate: createSentenceLocate(deps),
    move,
    scroll: () => scroll,
    highlight: () => highlight,
    writeScroll: (value: typeof scroll) => {
      scroll = value
    },
    replaceHighlight: (value: string | null) => {
      highlight = value
      scope.highlightGeneration++
    },
  }
}

it('commits a freshly resolved visible range after settling', async () => {
  const f = fixture()
  const replacement = document.createTextNode('First Target. last')
  f.deps.reveal.mockImplementation(async (_, operation) => {
    f.move(operation)
    f.root.replaceChildren(replacement)
  })
  expect(await f.locate(source)).toBe(true)
  expect(f.highlight()).toEqual(
    expect.objectContaining({ startContainer: replacement })
  )
  expect(f.scroll()).toEqual({ x: 30, y: 80 })
})

it.each([
  { ...source, owner: undefined },
  { ...source, owner: 'bob' },
  {
    ...source,
    anchor: { ...source.anchor, sourceUrl: 'https://example.com/other' },
  },
])(
  'rejects an unauthorized or different-page source before movement',
  async candidate => {
    const f = fixture()
    expect(await f.locate(candidate)).toBe(false)
    expect(f.deps.snapshotScroll).not.toHaveBeenCalled()
    expect(f.deps.reveal).not.toHaveBeenCalled()
    expect(f.highlight()).toBe('prior')
  }
)

it.each([
  (scope: LocateScope) => {
    scope.navigationGeneration++
  },
  (scope: LocateScope) => {
    scope.document = document.implementation.createHTMLDocument()
  },
  (scope: LocateScope) => {
    scope.learningSession = null
  },
  (scope: LocateScope) => {
    scope.accountGeneration++
  },
])('rejects a queued request when its captured scope changes', async change => {
  const f = fixture()
  const request = f.locate(source)
  change(f.scope)
  expect(await request).toBe(false)
  expect(f.deps.snapshotScroll).not.toHaveBeenCalled()
})

it.each([
  (scope: LocateScope) => {
    scope.navigationGeneration++
  },
  (scope: LocateScope) => {
    scope.document = document.implementation.createHTMLDocument()
  },
])('does not restore the viewport in a successor page', async navigate => {
  const f = fixture()
  f.deps.reveal.mockImplementation(async (_, operation) => {
    f.move(operation)
    navigate(f.scope)
  })
  expect(await f.locate(source)).toBe(false)
  expect(f.deps.restore).not.toHaveBeenCalled()
  expect(f.deps.commitHighlight).not.toHaveBeenCalled()
})

it.each([
  'account',
  'visibility',
  'cleared highlight',
  'replaced highlight',
  'removed sentence',
])('rolls back both axes on %s failure', async reason => {
  const f = fixture()
  f.deps.reveal.mockImplementation(async (_, operation) => {
    f.move(operation)
    switch (reason) {
      case 'account':
        f.scope.accountGeneration++
        break
      case 'visibility':
        f.deps.visible.mockReturnValue(false)
        break
      case 'cleared highlight':
        f.replaceHighlight(null)
        break
      case 'replaced highlight':
        f.replaceHighlight('new')
        break
      case 'removed sentence':
        f.root.textContent = 'Gone'
        break
    }
  })
  expect(await f.locate(source)).toBe(false)
  expect(f.scroll()).toEqual({ x: 3, y: 8 })
  expect(f.deps.commitHighlight).not.toHaveBeenCalled()
  expect(f.highlight()).toBe(
    reason === 'cleared highlight'
      ? null
      : reason === 'replaced highlight'
        ? 'new'
        : 'prior'
  )
})

function deferredOperation() {
  let finish!: () => void
  let started!: (operation: LocateOperation) => void
  const ready = new Promise<LocateOperation>(resolve => {
    started = resolve
  })
  const pending = new Promise<void>(resolve => {
    finish = resolve
  })
  return {
    ready,
    finish,
    run: (operation: LocateOperation) => {
      started(operation)
      return pending
    },
  }
}

function deferRestore(f: ReturnType<typeof fixture>) {
  const restore = deferredOperation()
  f.deps.restore.mockImplementationOnce(async (saved, operation) => {
    await restore.run(operation)
    operation.mutate(() => f.writeScroll(saved[0]))
  })
  return restore
}

it.each(['abort', 'timeout'])(
  'serializes %s rollback and revokes delayed reveal writes',
  async kind => {
    const f = fixture()
    jest.useFakeTimers()
    try {
      const reveal = deferredOperation()
      const restore = deferRestore(f)
      const cancellation = new AbortController()
      f.deps.reveal.mockImplementationOnce((_, operation) => {
        f.move(operation)
        return reveal.run(operation)
      })
      const older = f.locate(source, cancellation.signal)
      const revealOperation = await reveal.ready
      const later = f.locate(source)
      if (kind === 'abort') cancellation.abort()
      else await jest.advanceTimersByTimeAsync(50)
      const restoreOperation = await restore.ready
      expect(f.deps.snapshotScroll).toHaveBeenCalledTimes(1)
      expect(revealOperation.signal.aborted).toBe(true)
      // The restoration adapter succeeds before the next transaction starts.
      restore.finish()
      expect(await older).toBe(false)
      expect(restoreOperation.signal.aborted).toBe(true)
      expect(await later).toBe(true)
      expect(f.deps.snapshotScroll.mock.results[1].value).toEqual([
        { target: window, x: 3, y: 8 },
      ])
      const highlight = f.highlight()
      revealOperation.mutate(() => {
        f.writeScroll({ x: 0, y: 0 })
        f.replaceHighlight('stale')
      })
      reveal.finish()
      expect(f.highlight()).toBe(highlight)
      expect(f.scroll()).toEqual({ x: 30, y: 80 })
    } finally {
      jest.useRealTimers()
    }
  }
)

it('bounds restoration and revokes its writes before the next request', async () => {
  const f = fixture()
  jest.useFakeTimers()
  try {
    const restore = deferRestore(f)
    f.deps.visible.mockReturnValueOnce(false)
    const older = f.locate(source)
    const lifetime = await restore.ready
    const later = f.locate(source)
    f.replaceHighlight('replacement during rollback')
    await jest.advanceTimersByTimeAsync(50)
    expect(await older).toBe(false)
    expect(await later).toBe(false)
    expect(f.highlight()).toBe('replacement during rollback')
    const highlight = f.highlight()
    expect(lifetime.signal.aborted).toBe(true)
    lifetime.mutate(() => {
      f.writeScroll({ x: 0, y: 0 })
      f.replaceHighlight('stale')
    })
    restore.finish()
    await Promise.resolve()
    expect(f.highlight()).toBe(highlight)
    expect(f.scroll()).toEqual({ x: 30, y: 80 })
  } finally {
    jest.useRealTimers()
  }
})

it('revokes a pending restoration on same-URL navigation', async () => {
  const f = fixture()
  const restore = deferRestore(f)
  f.deps.visible.mockReturnValueOnce(false)
  const older = f.locate(source)
  await restore.ready
  f.scope.navigationGeneration++
  f.replaceHighlight(null)
  f.writeScroll({ x: 400, y: 500 })
  restore.finish()
  expect(await older).toBe(false)
  expect(f.scroll()).toEqual({ x: 400, y: 500 })
  expect(f.highlight()).toBeNull()
})

it('captures fresh range targets once with their independent positions', async () => {
  const f = fixture()
  const replacement = document.createElement('span')
  replacement.textContent = 'First Target. last'
  f.deps.snapshotScroll.mockImplementationOnce(() => [
    { target: window, x: 3, y: 8 },
  ])
  f.deps.snapshotScroll.mockImplementationOnce(() => [
    { target: window, x: 30, y: 80 },
    { target: replacement, x: 11, y: 22 },
  ])
  f.deps.snapshotScroll.mockImplementation(() => [
    { target: replacement, x: 100, y: 200 },
  ])
  let original: Range | undefined
  let fresh: Node | undefined
  f.deps.reveal.mockImplementation(async (range, operation, resolve) => {
    original = range
    f.move(operation)
    f.root.replaceChildren(replacement)
    fresh = resolve()?.startContainer
    resolve()
    f.deps.visible.mockReturnValue(false)
  })
  expect(await f.locate(source)).toBe(false)
  expect(original).toBeDefined()
  expect(f.deps.snapshotScroll).toHaveBeenNthCalledWith(1, original)
  expect(fresh).toBe(replacement.firstChild)
  expect(f.deps.restore).toHaveBeenCalledWith(
    [
      { target: window, x: 3, y: 8 },
      { target: replacement, x: 11, y: 22 },
    ],
    expect.anything()
  )
})

function tomeshelfFixture(
  html = '<p data-tomeshelf-block="4">First Target. last</p>'
) {
  const f = fixture()
  document.head.innerHTML =
    '<meta name="generator" content="tomeshelf dev"><meta name="tomeshelf:book" content="book">'
  f.root.id = 'tomeshelf-content'
  Object.assign(f.root.dataset, {
    tomeshelfLocate: '1',
    tomeshelfRender: '12',
    tomeshelfDocument: '2',
  })
  f.root.innerHTML = html
  return { ...f, locate: createLocalSentenceLocate(f.deps).locate }
}

it('retries without revealing when Tomeshelf never acknowledges', async () => {
  const f = tomeshelfFixture()
  const ids: string[] = []
  f.root.addEventListener('tomeshelf:locate-begin', event => {
    ids.push((event as CustomEvent).detail.requestId)
  })
  jest.useFakeTimers()
  try {
    const result = f.locate(source)
    await jest.advanceTimersByTimeAsync(50)
    expect(await result).toBe(false)
    expect(ids.length).toBeGreaterThan(1)
    expect(new Set(ids).size).toBe(ids.length)
    expect(f.deps.reveal).not.toHaveBeenCalled()
    expect(f.deps.restore).not.toHaveBeenCalled()
    expect(f.highlight()).toBe('prior')
  } finally {
    jest.useRealTimers()
    document.head.replaceChildren()
  }
})

function observeTomeshelf(article: HTMLElement, override = {}) {
  const begins = jest.fn()
  const complete = jest.fn()
  const cancel = jest.fn()
  article.addEventListener('tomeshelf:locate-begin', event => {
    const detail = (event as CustomEvent).detail
    begins(detail)
    article.dispatchEvent(
      new CustomEvent('tomeshelf:locate-ack', {
        detail: {
          ...detail,
          bookId: 'book',
          document: 2,
          token: 7,
          ...override,
        },
      })
    )
  })
  article.addEventListener('tomeshelf:locate-complete', event => {
    complete((event as CustomEvent).detail)
  })
  article.addEventListener('tomeshelf:locate-cancel', event => {
    cancel((event as CustomEvent).detail)
  })
  return { begins, complete, cancel }
}

describe('Tomeshelf v1 Locate', () => {
  afterEach(() => {
    jest.useRealTimers()
    document.head.replaceChildren()
  })

  it('ignores a late acknowledgement and reveals on the next synchronous one', async () => {
    jest.useFakeTimers()
    const f = tomeshelfFixture()
    const ids: string[] = []
    const completed = jest.fn()
    f.root.addEventListener('tomeshelf:locate-complete', event => {
      completed((event as CustomEvent).detail.requestId)
    })
    f.root.addEventListener('tomeshelf:locate-begin', event => {
      const detail = (event as CustomEvent).detail
      ids.push(detail.requestId)
      const acknowledge = () =>
        f.root.dispatchEvent(
          new CustomEvent('tomeshelf:locate-ack', {
            detail: { ...detail, bookId: 'book', document: 2, token: 7 },
          })
        )
      if (ids.length === 1) setTimeout(acknowledge, 1)
      else acknowledge()
    })
    const result = f.locate(source)
    await jest.advanceTimersByTimeAsync(1)
    expect(ids).toHaveLength(1)
    expect(f.deps.reveal).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(25)
    expect(await result).toBe(true)
    expect(new Set(ids).size).toBe(2)
    expect(completed).toHaveBeenCalledWith(ids[1])
    expect(f.deps.reveal).toHaveBeenCalledTimes(1)
  })

  it.each([
    { requestId: 'different' },
    { render: 13 },
    { bookId: 'another' },
    { document: 1 },
    { token: '7' },
  ])('declines an acknowledgement with invalid identity %p', async override => {
    jest.useFakeTimers()
    const f = tomeshelfFixture()
    const reader = observeTomeshelf(f.root, override)
    const result = f.locate(source)
    await jest.advanceTimersByTimeAsync(50)
    expect(await result).toBe(false)
    expect(reader.begins).toHaveBeenCalled()
    expect(reader.cancel).not.toHaveBeenCalled()
    expect(f.deps.reveal).not.toHaveBeenCalled()
  })

  it.each(['<p>', '<p data-tomeshelf-block="0">'])(
    'leaves unaddressable coordinates in %s untouched',
    async opening => {
      const f = tomeshelfFixture(opening + 'First Target. last</p>')
      const reader = observeTomeshelf(f.root)
      expect(await f.locate(source)).toBe(false)
      expect(reader.begins).not.toHaveBeenCalled()
      expect(f.scroll()).toEqual({ x: 3, y: 8 })
      expect(f.highlight()).toBe('prior')
    }
  )

  it('completes at the raw UTF-16 offset in the innermost block after a split', async () => {
    const f = tomeshelfFixture(
      '<li data-tomeshelf-block="3"><p data-tomeshelf-block="4">First   <em>🦉  Target.</em> last</p></li>'
    )
    const candidate = {
      ...source,
      anchor: { ...source.anchor, before: 'First 🦉 ' },
    }
    const reader = observeTomeshelf(f.root)
    const text = f.root.querySelector('em')!.firstChild as Text
    f.deps.reveal.mockImplementation(async (_, operation) => {
      expect(reader.begins).toHaveBeenCalledWith({
        requestId: expect.any(String),
        render: 12,
      })
      expect(reader.complete).not.toHaveBeenCalled()
      f.move(operation)
      text.splitText(4)
    })
    expect(await f.locate(candidate)).toBe(true)
    expect(reader.complete).toHaveBeenCalledWith({
      ...reader.begins.mock.calls[0][0],
      bookId: 'book',
      document: 2,
      token: 7,
      block: 4,
      offset: 12,
    })
    expect(reader.cancel).not.toHaveBeenCalled()
    expect(f.highlight()).toEqual(
      expect.objectContaining({
        startContainer: text.nextSibling,
        startOffset: 0,
      })
    )
  })

  it('cancels when a freshly resolved start loses its valid block', async () => {
    const f = tomeshelfFixture()
    const reader = observeTomeshelf(f.root)
    f.deps.reveal.mockImplementation(async (_, operation) => {
      f.move(operation)
      f.root.firstElementChild!.removeAttribute('data-tomeshelf-block')
    })
    expect(await f.locate(source)).toBe(false)
    expect(reader.complete).not.toHaveBeenCalled()
    expect(reader.cancel).toHaveBeenCalledWith({
      ...reader.begins.mock.calls[0][0],
      bookId: 'book',
      document: 2,
      token: 7,
    })
    expect(f.highlight()).toBe('prior')
    expect(f.deps.restore).not.toHaveBeenCalled()
  })

  it.each<{
    reason: string
    discardOn?: string
    start?: string
    move?: string
    expired?: boolean
  }>([
    { reason: 'render' },
    { reason: 'abort' },
    { reason: 'timeout' },
    { reason: 'wheel', discardOn: 'wheel' },
    { reason: 'pointerdown', discardOn: 'click' },
    {
      reason: 'long press',
      start: 'pointerdown',
      discardOn: 'click',
      expired: true,
    },
    { reason: 'pointerup', discardOn: 'click' },
    { reason: 'touchmove', discardOn: 'touchend' },
    {
      reason: 'touch drag after press',
      start: 'pointerdown',
      discardOn: 'touchend',
      move: 'touchmove',
    },
    { reason: 'touchend', discardOn: 'touchend' },
    { reason: 'keydown', discardOn: 'keydown' },
    { reason: 'popstate', discardOn: 'popstate' },
  ])(
    'revokes pending writes and honors reader cancellation timing for $reason',
    async ({ reason, discardOn, start = reason, move, expired }) => {
      jest.useFakeTimers()
      const f = tomeshelfFixture()
      const reader = observeTomeshelf(f.root)
      const reveal = deferredOperation()
      const cancellation = new AbortController()
      f.deps.reveal.mockImplementation(async (_, operation) => {
        f.move(operation)
        await reveal.run(operation)
        f.move(operation)
      })
      const result = f.locate(source, cancellation.signal)
      await Promise.resolve()
      expect(reader.begins).toHaveBeenCalledTimes(1)
      const operation = await reveal.ready
      const successor = { x: 400, y: 500 }
      const discard = jest.fn(() => f.writeScroll(successor))
      if (reason === 'render') f.root.dataset.tomeshelfRender = '13'
      else if (reason === 'abort') cancellation.abort()
      else if (discardOn) {
        f.root.addEventListener(discardOn, discard, { once: true })
        f.root.dispatchEvent(new Event(start, { bubbles: true }))
        if (move) f.root.dispatchEvent(new Event(move, { bubbles: true }))
        if (discardOn !== start) {
          expect(operation.signal.aborted).toBe(true)
          operation.mutate(() => f.writeScroll({ x: 0, y: 0 }))
          await jest.advanceTimersByTimeAsync(expired ? 5001 : 30)
          expect(f.scroll()).toEqual({ x: 30, y: 80 })
          expect(reader.cancel).not.toHaveBeenCalled()
          f.root.dispatchEvent(new Event(discardOn, { bubbles: true }))
        }
      }
      if (reason !== 'timeout') {
        operation.mutate(() => f.writeScroll({ x: 0, y: 0 }))
      }
      await jest.advanceTimersByTimeAsync(reason === 'timeout' ? 50 : 1)
      expect(await result).toBe(false)
      reveal.finish()
      await Promise.resolve()
      expect(operation.signal.aborted).toBe(true)
      expect(reader.complete).not.toHaveBeenCalled()
      expect(reader.cancel).toHaveBeenCalledTimes(expired ? 0 : 1)
      if (discardOn) {
        expect(discard).toHaveBeenCalledTimes(1)
        if (!expired) {
          expect(discard.mock.invocationCallOrder[0]).toBeLessThan(
            reader.cancel.mock.invocationCallOrder[0]
          )
        }
      }
      expect(f.deps.restore).not.toHaveBeenCalled()
      expect(f.scroll()).toEqual(discardOn ? successor : { x: 30, y: 80 })
      expect(f.highlight()).toBe('prior')
    }
  )
})
