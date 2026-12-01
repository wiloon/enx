// ADR-103 Decision 5: hovering one side of a span pair in a sentence card
// highlights its counterpart. jsdom has no layout, so each character of a
// card paragraph is given a 10px cell: the original on one line, the
// translation on the next.

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('@/lib/sentry', () => ({ initSentry: jest.fn() }))
jest.mock('@/config/env', () => ({
  config: { frontendBaseUrl: 'http://localhost:3000' },
}))
jest.mock('@/lib/assumedLanguageQuery', () => ({
  assumedLanguage: async () => 'zh-Hans',
}))
jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))

import { sendMessageToBackground } from '@/services/api'
import { sentenceCardId, type SentenceEntry } from '@/lib/panelHistory'
import { emptyPanelHistory, panelHistoryKey } from '@/lib/panelHistoryStore'
import { pendingSentenceKey } from '@/lib/sidePanel'
import { installPanelHistoryChrome } from '@/test/installPanelHistoryChrome'
import SidePanel from '../SidePanel'

const TAB = 7
const SENTENCE = 'Big firms pay well.'
const SENTENCE_ID = sentenceCardId(SENTENCE)
const CHINESE = '大公司给得多。'
const PAIRS = [{ original: 'Big firms', translation: '大公司' }]

const mockSend = sendMessageToBackground as jest.Mock

const LINE: Record<string, number> = {
  'sidepanel-sentence': 0,
  'sidepanel-chinese': 20,
}

beforeAll(() => {
  Range.prototype.getClientRects = function (this: Range) {
    const top =
      LINE[this.startContainer.parentElement?.dataset.testid ?? ''] ?? -100
    return [
      {
        left: this.startOffset * 10,
        right: this.endOffset * 10,
        top,
        bottom: top + 10,
      },
    ] as unknown as DOMRectList
  }
})

let sessionBag: Record<string, unknown>

beforeEach(() => {
  jest.clearAllMocks()
  CSS.highlights.clear()
  window.history.replaceState({}, '', `/sidepanel.html?tabId=${TAB}`)
  sessionBag = installPanelHistoryChrome({ tabId: TAB }).sessionBag
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)
  mockSend.mockResolvedValue({ success: false })
})

const show = async (entry: Partial<SentenceEntry>) => {
  sessionBag[panelHistoryKey(TAB)] = {
    ...emptyPanelHistory(),
    entries: [
      {
        kind: 'sentence',
        id: SENTENCE_ID,
        sentence: SENTENCE,
        clickedWord: '',
        status: 'loaded',
        chinese: CHINESE,
        errorMessage: '',
        words: [],
        ...entry,
      },
    ],
  }
  const view = render(<SidePanel />)
  await screen.findByText('History · 1')
  return view
}

// Moves the pointer onto the first character of `text` in a card paragraph.
const hover = (
  testId: 'sidepanel-sentence' | 'sidepanel-chinese',
  text: string
) => {
  const el = screen.getByTestId(testId)
  const at = el.textContent!.indexOf(text)
  expect(at).toBeGreaterThanOrEqual(0)
  // jsdom has no PointerEvent, so fireEvent.pointerMove would drop the
  // coordinates.
  fireEvent(
    el,
    new MouseEvent('pointermove', {
      bubbles: true,
      clientX: at * 10 + 5,
      clientY: LINE[testId] + 5,
    })
  )
}

const marked = (): string[] =>
  [...(CSS.highlights.get('enx-sp-pair') ?? [])].map(range => range.toString())

describe('SidePanel span pairs (ADR-103)', () => {
  it('highlights the counterpart of the hovered side, in both directions', async () => {
    await show({ pairs: PAIRS })

    hover('sidepanel-sentence', 'firms')
    expect(marked()).toEqual(['大公司'])

    hover('sidepanel-chinese', '公司')
    expect(marked()).toEqual(['Big firms'])
  })

  it('clears the mark over unpaired text and when the pointer leaves', async () => {
    await show({ pairs: PAIRS })

    hover('sidepanel-sentence', 'Big')
    expect(marked()).toEqual(['大公司'])
    hover('sidepanel-sentence', 'well')
    expect(CSS.highlights.has('enx-sp-pair')).toBe(false)

    hover('sidepanel-sentence', 'Big')
    expect(marked()).toEqual(['大公司'])
    fireEvent.pointerLeave(screen.getByTestId('sidepanel-sentence'))
    expect(CSS.highlights.has('enx-sp-pair')).toBe(false)
  })

  it.each([
    ['a card saved before pairs existed', {}],
    ['a card whose reply had none', { pairs: [] }],
    [
      'a pair with a missing side',
      { pairs: [{ original: 'Big firms', translation: '巨头' }] },
    ],
  ])('marks nothing on %s', async (_name, entry) => {
    await show(entry)

    hover('sidepanel-sentence', 'Big')
    expect(CSS.highlights.has('enx-sp-pair')).toBe(false)
    hover('sidepanel-chinese', '大')
    expect(CSS.highlights.has('enx-sp-pair')).toBe(false)
  })

  const sentencePage = () => {
    sessionBag[pendingSentenceKey(TAB)] = {
      sentence: SENTENCE,
      word: '',
      createdAt: 1,
      eventId: 'e1',
    }
    return render(<SidePanel />)
  }

  it('stores the pairs of a new translation and marks them after a reload', async () => {
    mockSend.mockImplementation(async () => ({
      success: true,
      chinese: CHINESE,
      pairs: PAIRS,
    }))
    const view = sentencePage()
    await screen.findByText(CHINESE)
    hover('sidepanel-sentence', 'Big')
    expect(marked()).toEqual(['大公司'])

    view.unmount()
    CSS.highlights.clear()
    render(<SidePanel />)
    await screen.findByText(CHINESE)
    hover('sidepanel-chinese', '大')

    expect(marked()).toEqual(['Big firms'])
  })

  it('marks the pairs of a sentence-with-words reply after a history reload', async () => {
    sessionBag[panelHistoryKey(TAB)] = {
      ...emptyPanelHistory(),
      entries: [
        {
          kind: 'word',
          word: 'firms',
          key: 'firms',
          dictionaryStatus: 'loaded',
          dictionaryChinese: '公司',
          contextStatus: 'none',
        },
      ],
    }
    mockSend.mockImplementation(async ({ type }) =>
      type === 'translateSentenceWithWords'
        ? {
            success: true,
            chinese: CHINESE,
            words: [{ word: 'firms', chinese: '企业', why: '' }],
            pairs: PAIRS,
          }
        : { success: false }
    )

    const view = sentencePage()
    await screen.findByText('企业')
    view.unmount()
    CSS.highlights.clear()
    mockSend.mockClear()
    render(<SidePanel />)
    await screen.findByText(CHINESE)
    hover('sidepanel-chinese', '大')

    expect(marked()).toEqual(['Big firms'])
    expect(mockSend).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'translateSentenceWithWords' })
    )
  })

  it.each([
    ['omits the pairs', {}],
    ['returns no pairs', { pairs: [] }],
  ])(
    'hides old pairs while retrying and replaces them when the reply %s',
    async (_name, extra) => {
      let answer: (response: object) => void = () => {}
      mockSend.mockImplementation(
        () => new Promise(resolve => (answer = resolve))
      )
      await show({ status: 'error', errorMessage: 'down', pairs: PAIRS })

      fireEvent.click(screen.getByTestId('sidepanel-retry-sentence'))
      await screen.findByTestId('sidepanel-loading')
      hover('sidepanel-sentence', 'Big')
      expect(marked()).toEqual([])

      await act(async () =>
        answer({ success: true, chinese: CHINESE, ...extra })
      )
      await screen.findByText(CHINESE)
      hover('sidepanel-sentence', 'Big')

      expect(marked()).toEqual([])
      await waitFor(() =>
        expect(
          (
            sessionBag[panelHistoryKey(TAB)] as {
              entries: SentenceEntry[]
            }
          ).entries[0].pairs
        ).toEqual([])
      )
    }
  )
})
