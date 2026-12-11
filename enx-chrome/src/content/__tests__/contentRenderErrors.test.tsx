// ADR-117: a render error in a content-script overlay is reported once, tagged
// `content`, and leaves nothing in the host document. The flow is the content
// script's own: the anonymous reader selects text and presses the translate
// button, which opens the sign-in overlay (a production render site).

import { enableReporting, sentEnvelopeEvents } from '@/test/sentryProbe'
import { showAllObserved } from '@/test/fakeIntersectionObserver'

jest.mock('@/config/env')
jest.mock('@/components/WordPopover', () => ({
  __esModule: true,
  default: () => {
    throw new Error('enx-secret-phrase')
  },
}))

const EXTENSION_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'
const ARTICLE_TEXT =
  'The quick fox jumps over the lazy dog while the patient reader keeps ' +
  'reading this paragraph about animals.'

type Listener = (
  request: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void
) => unknown
type Message = { type?: string; envelope?: unknown }

let reporting: ReturnType<typeof enableReporting>
let sent: Message[]

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0))
}

beforeAll(() => {
  const box = { left: 0, top: 0, right: 9, bottom: 9, width: 9, height: 9 }
  Range.prototype.getClientRects = () => [box] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => box as DOMRect
  const proto = HTMLElement.prototype as HTMLElement & {
    showPopover?: () => void
    hidePopover?: () => void
  }
  proto.showPopover ??= () => {}
  proto.hidePopover ??= () => {}
})

beforeEach(() => {
  reporting = enableReporting()
  sent = []
  for (const method of ['log', 'debug', 'warn', 'error'] as const) {
    jest.spyOn(console, method).mockImplementation(() => {})
  }
  ;(chrome.runtime as { id?: string }).id = EXTENSION_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: (response: unknown) => void) => {
      sent.push(message)
      if (!callback) return Promise.resolve()
      if (message.type === 'learningAccess') callback({ access: 'anonymous' })
      else if (message.type === 'shouldAutoEnable') {
        callback({ success: true, autoEnable: false })
      } else callback({ success: true })
    }
  )
  document.head.innerHTML = ''
  document.body.innerHTML = `<article><p>${ARTICLE_TEXT}</p></article>`
})

afterEach(() => {
  reporting.restore()
  jest.restoreAllMocks()
})

it('reports a render error in the sign-in overlay once, and the overlay renders nothing', async () => {
  let send!: (request: unknown) => Promise<unknown>
  await jest.isolateModulesAsync(async () => {
    await import('../content')
    const calls = (chrome.runtime.onMessage.addListener as jest.Mock).mock.calls
    const listener = calls[calls.length - 1][0] as Listener
    send = request =>
      new Promise(resolve => listener(request, {}, resolve))
  })
  await send({ action: 'enxRun' })
  showAllObserved()
  await settle()

  const text = document.querySelector('article p')!.firstChild as Text
  const range = document.createRange()
  range.setStart(text, text.data.indexOf('quick'))
  range.setEnd(text, text.data.indexOf('jumps') + 'jumps'.length)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  document
    .querySelector('article p')!
    .dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  await settle()
  document
    .querySelector('.enx-selection-translate-button')!
    .shadowRoot!.querySelector('button')!
    .click()
  await settle()

  const events = await sentEnvelopeEvents(() => sent, 1)
  expect(events).toHaveLength(1)
  expect(events[0].tags?.context).toBe('content')
  expect(JSON.stringify(events)).not.toContain('enx-secret-phrase')
  const overlay = document.querySelector('#enx-anchored-overlay')
  expect(overlay?.shadowRoot?.textContent ?? '').not.toContain('Sign in')
  expect(reporting.fetchMock).not.toHaveBeenCalled()
})
