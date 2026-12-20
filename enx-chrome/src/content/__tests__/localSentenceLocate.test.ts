import { deferred } from '@/test/deferred'
import {
  backgroundAnswer,
  FakeNavigation,
  installPageStubs,
  loadContentScript,
  SPA_ORIGINS,
  silenceConsole,
  standDownContentScripts,
} from '@/test/contentPageDriver'
import type { LocateOperation } from '@/lib/sentenceLocate'
import type { SentenceSource } from '@/types'

jest.mock('@/config/env')
const mockReveal = jest.fn<Promise<void>, [Range, LocateOperation]>()
jest.mock('../sentenceScroll', () => ({
  createSentenceScroll: () => ({
    snapshotScroll: () => [{ target: window, x: 0, y: 0 }],
    reveal: mockReveal,
    restore: async () => {},
  }),
}))
jest.mock('@/lib/sentenceVisibility', () => ({
  isSentenceRangeVisible: () => true,
}))
installPageStubs()

const sentence = 'A sentence for local Locate.'
const source: SentenceSource = {
  owner: 'alice',
  bookKey: location.href,
  anchor: {
    sentence,
    before: '',
    after: '',
    offset: 0,
    articleLength: sentence.length,
    sourceUrl: location.href,
    title: '',
    occurredAt: 0,
  },
}

let subject: string
beforeEach(() => {
  subject = 'alice'
  silenceConsole()
  mockReveal.mockReset()
  document.body.innerHTML = `<article><p>${sentence}</p></article>`
  CSS.highlights.clear()
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message, callback) => {
      const answer = backgroundAnswer(message, {
        learningAccess: () => ({ access: 'signed-in', subject }),
      })
      callback?.(answer)
      return Promise.resolve(answer)
    }
  )
})
afterEach(() => {
  standDownContentScripts()
  delete (window as { navigation?: unknown }).navigation
  jest.restoreAllMocks()
})

it.each([
  'click',
  'keydown',
  'accountChanged',
  'enxStop',
  'sessionExpired',
  'navigation',
  'orphan',
  'replacement',
  'abort',
  'failure',
  'success',
])(
  'settles two local requests and releases their handlers on %s',
  async cause => {
    const navigation = new FakeNavigation()
    ;(window as { navigation?: unknown }).navigation = navigation
    let content!: typeof import('../content')
    const send = await loadContentScript(SPA_ORIGINS, async () => {
      content = await import('../content')
    })
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    const started = deferred<LocateOperation>()
    const release = deferred<void>()
    let lateWrite = false
    mockReveal
      .mockImplementationOnce(async (_, operation) => {
        started.resolve(operation)
        await release.promise
        operation.mutate(() => {
          lateWrite = true
        })
        if (cause === 'failure') throw new Error('reveal failed')
      })
      .mockResolvedValue(undefined)
    const add = jest.spyOn(document, 'addEventListener')
    const remove = jest.spyOn(document, 'removeEventListener')
    const cancel = new AbortController()
    const locate = () =>
      cause === 'abort'
        ? content.locateLocalSentence(source, cancel.signal)
        : send({ action: 'locateSentence', source }).then(
            reply => reply.success
          )
    const first = locate()
    const second = locate()
    const handlers = add.mock.calls.filter(
      ([type, , capture]) =>
        ['click', 'keydown'].includes(type) && capture === true
    )
    expect(handlers).toHaveLength(4)
    const operation = await started.promise
    switch (cause) {
      case 'click':
      case 'keydown':
        document.dispatchEvent(new Event(cause))
        break
      case 'navigation':
        navigation.navigate('http://localhost/next')
        break
      case 'orphan':
        standDownContentScripts()
        break
      case 'abort':
        cancel.abort()
        break
      case 'replacement': {
        const range = document.createRange()
        range.setStart(document.querySelector('p')!.firstChild!, 0)
        range.setEnd(document.querySelector('p')!.firstChild!, 1)
        content.setActiveSentenceHighlight(range)
        break
      }
      case 'failure':
      case 'success':
        release.resolve()
        break
      default:
        await send({ action: cause })
    }
    if (!['success', 'failure'].includes(cause))
      expect(operation.signal.aborted).toBe(true)
    expect(await first).toBe(cause === 'success')
    expect(await second).toBe(['success', 'failure'].includes(cause))
    for (const args of handlers) expect(remove).toHaveBeenCalledWith(...args)
    expect(operation.signal.aborted).toBe(true)
    const highlighted = CSS.highlights.get('enx-active-sentence')
    expect([...(highlighted ?? [])].map(range => range.toString())).toEqual(
      ['success', 'failure'].includes(cause)
        ? [sentence]
        : cause === 'replacement'
          ? ['A']
          : []
    )
    release.resolve()
    await release.promise
    expect(lateWrite).toBe(['success', 'failure'].includes(cause))
    expect(CSS.highlights.get('enx-active-sentence')).toBe(highlighted)
  }
)

it('rejects the old owner after account switch and re-enable in the same document', async () => {
  const send = await loadContentScript(SPA_ORIGINS)
  mockReveal.mockResolvedValue(undefined)
  await send({ action: 'enxRun' })
  expect(await send({ action: 'locateSentence', source })).toEqual({
    success: true,
  })
  subject = 'bob'
  await send({ action: 'accountChanged' })
  await send({ action: 'enxRun' })
  expect(await send({ action: 'locateSentence', source })).toEqual({
    success: false,
  })
  expect(CSS.highlights.has('enx-active-sentence')).toBe(false)
  expect(
    await send({
      action: 'locateSentence',
      source: { ...source, owner: 'bob' },
    })
  ).toEqual({ success: true })
})
