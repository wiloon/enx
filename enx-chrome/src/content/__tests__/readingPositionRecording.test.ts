// Reading positions (ADR-081 Decision 1, ADR-082, #897): a click lookup, a
// phrase lookup and a drag-select translation each send the sentence's
// anchor to the background writer at once. These tests load the real
// content script against a jsdom page and a fake background.

import {
  clickWordIn as clickWord,
  installPageStubs,
  LIVE_ID,
  resetReadingPositionPage,
  loadContentScript,
  settle,
  signedInRecordingAccess,
  textHolding,
} from '@/test/contentPageDriver'

jest.mock('@/config/env')

type Message = {
  type?: string
  action?: string
  bookKey?: string
  anchor?: Record<string, unknown>
}

const PAGE_URL = 'http://localhost/ebooks/austen/sense?utm_source=feed#ch1'
const BOOK = 'http://localhost/ebooks/austen/sense'

const ECP = (word: string) => ({
  Key: word,
  English: word,
  Chinese: '词',
  Pronunciation: '',
  LoadCount: 1,
  Known: false,
  WordType: 0,
})

let sent: Message[]
let access: 'signed-in' | 'signed-out'
let confirmedSession: boolean

const respond = (message: Message & { word?: string }): unknown => {
  switch (message.type) {
    case 'learningAccess':
      if (access === 'signed-out') return { access }
      return confirmedSession
        ? signedInRecordingAccess
        : { access, subject: signedInRecordingAccess.subject }
    case 'getReviewWords':
      return { success: true, reviewWords: [] }
    case 'getOneWord':
      return { success: true, ecp: ECP(message.word ?? 'word') }
    case 'shouldAutoEnable':
      return { success: true, autoEnable: false }
    default:
      return { success: true }
  }
}

// Selects from the start of `from` to the end of `to` and releases the mouse.
const select = async (
  from: [selector: string, text: string],
  to: [selector: string, text: string]
) => {
  const start = textHolding(...from)
  const end = textHolding(...to)
  const range = document.createRange()
  range.setStart(start, start.data.indexOf(from[1]))
  range.setEnd(end, end.data.indexOf(to[1]) + to[1].length)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  end.parentElement!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  await settle()
}

const clickTranslateButton = async () => {
  const overlay = document.querySelector('.enx-selection-translate-button')
  overlay!.shadowRoot!.querySelector('button')!.click()
  await settle()
}

const positions = () => sent.filter(m => m.type === 'recordReadingPosition')
const flushes = () => sent.filter(m => m.type === 'flushReadingPositions')

const STORY = 'The reader turns another page of the long story. '.repeat(16)

const BOOK_PAGE = `
  <nav><a href="/">Standard Ebooks</a></nav>
  <article>
    <h1>Sense and Sensibility</h1>
    <p id="one">The family of Dashwood had long been settled in Sussex.   Their estate
      was large, and their residence was at <em>Norland Park</em>, in the centre of their property.</p>
    <p id="two">${STORY}</p>
  </article>`

const ARTICLE = `Sense and Sensibility The family of Dashwood had long been settled in Sussex. Their estate was large, and their residence was at Norland Park, in the centre of their property. ${STORY.trim()}`

installPageStubs()

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  sent = []
  access = 'signed-in'
  confirmedSession = true
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: (response: unknown) => void) => {
      sent.push(message)
      if (callback) callback(respond(message))
    }
  )
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  window.history.replaceState({}, '', PAGE_URL)
  document.head.innerHTML = ''
  document.title = 'Sense and Sensibility'
  document.body.innerHTML = BOOK_PAGE
  jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
})

afterEach(resetReadingPositionPage)

const enable = async () => {
  const send = await loadContentScript()
  expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
}

const RESIDENCE_SENTENCE =
  'Their estate was large, and their residence was at Norland Park, in the centre of their property.'

describe('recording a reading position', () => {
  beforeEach(() => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
  })
  it('sends the clicked word’s sentence, located in the article, for a click lookup', async () => {
    await enable()

    await clickWord('#one', 'residence')

    const offset = ARTICLE.indexOf('Their estate')
    expect(positions()).toEqual([
      {
        type: 'recordReadingPosition',
        bookKey: BOOK,
        owner: 'user-a',
        positionSession: 'confirmed-session',
        anchor: {
          sentence: RESIDENCE_SENTENCE,
          before: 'ad long been settled in Sussex. ',
          after: ' The reader turns another page o',
          offset,
          articleLength: ARTICLE.length,
          sourceUrl: BOOK,
          title: 'Sense and Sensibility',
          occurredAt: 1_700_000_000_000,
        },
      },
    ])
  })

  it('does not enqueue a lookup without a confirmed page session', async () => {
    confirmedSession = false
    await enable()

    await clickWord('#one', 'residence')

    expect(sent).toContainEqual(expect.objectContaining({ type: 'getOneWord', word: 'residence' }))
    expect(positions()).toEqual([])
  })

  it('does not flush after the page session is lost', async () => {
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    await clickWord('#one', 'residence')
    expect(positions()).toHaveLength(1)
    access = 'signed-out'
    await send({ action: 'sessionExpired', cause: 'signed-out' })
    window.dispatchEvent(new Event('pagehide'))

    expect(flushes()).toEqual([])
  })

  it('sends the sentence around a phrase once the phrase is looked up', async () => {
    await enable()

    await select(['#one', 'long been'], ['#one', 'settled'])
    expect(positions()).toEqual([])
    await clickTranslateButton()

    expect(positions()).toHaveLength(1)
    expect(positions()[0].anchor).toMatchObject({
      sentence: 'The family of Dashwood had long been settled in Sussex.',
      before: 'Sense and Sensibility ',
      offset: ARTICLE.indexOf('The family'),
    })
  })

  it('sends the selected text itself for a drag-select translation', async () => {
    await enable()

    await select(['#one', 'Their estate'], ['#one em', 'Norland Park'])
    await clickTranslateButton()

    expect(sent.some(m => m.type === 'openSentencePanel')).toBe(true)
    expect(positions()).toHaveLength(1)
    expect(positions()[0].anchor).toMatchObject({
      sentence:
        'Their estate was large, and their residence was at Norland Park',
      offset: ARTICLE.indexOf('Their estate'),
    })
  })

  it('sends nothing for a sentence it cannot locate in the article', async () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<aside id="aside"><p>Outside the article stands a sidebar note.</p></aside>'
    )
    await enable()

    await select(['#aside', 'Outside'], ['#aside', 'stands'])
    await clickTranslateButton()

    const translation = sent.find(m => m.type === 'openSentencePanel')
    expect(translation).toBeDefined()
    expect(translation).not.toHaveProperty('source')
    expect(positions()).toEqual([])
  })

  it('asks the background to write at once when the tab is hidden or unloads', async () => {
    await enable()
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pagehide'))
    expect(flushes()).toEqual([])

    await clickWord('#one', 'residence')
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(flushes()).toHaveLength(1)

    await clickWord('#one', 'Dashwood')
    window.dispatchEvent(new Event('pagehide'))
    expect(flushes()).toHaveLength(2)
  })
})

describe('reading feature gates in content script', () => {
  it('skips reading position and document messages with both flags off while preserving lookup, translation and Locate', async () => {
    window.scrollTo = jest.fn()
    jest
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockReturnValue(1000)
    jest
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockReturnValue(800)
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })

    await clickWord('#one', 'residence')
    await select(['#one', 'Their estate'], ['#one em', 'Norland Park'])
    await clickTranslateButton()

    expect(sent.some(m => m.type === 'getOneWord')).toBe(true)
    const translation = sent.find(m => m.type === 'openSentencePanel') as
      | (Message & { source?: Record<string, unknown> })
      | undefined
    expect(translation?.source).toMatchObject({
      bookKey: BOOK,
      owner: 'user-a',
    })
    const rect = {
      left: 10,
      top: 10,
      right: 110,
      bottom: 30,
      width: 100,
      height: 20,
      x: 10,
      y: 10,
      toJSON: () => ({}),
    } as DOMRect
    jest.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(rect)
    jest.spyOn(Range.prototype, 'getClientRects').mockReturnValue([
      rect,
    ] as unknown as DOMRectList)
    expect(
      await send({ action: 'locateSentence', source: translation!.source })
    ).toEqual({ success: true })

    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pagehide'))
    expect(await send({ action: 'getReadingDocument' })).toBeNull()
    expect(
      await send({
        action: 'revealReadingAnchor',
        bookKey: BOOK,
        owner: 'user-a',
        anchor: (translation!.source as { anchor: unknown }).anchor,
      })
    ).toEqual({ success: false })
    for (const type of [
      'recordReadingPosition',
      'flushReadingPositions',
      'openReadingPosition',
      'resumeReadingPosition',
      'clearReadingPositionHandoff',
      'readingDocumentChanged',
    ]) {
      expect(sent.filter(m => m.type === type)).toEqual([])
    }
  })

  it('keeps document reporting and pin reveal with pins-only while sending no position messages', async () => {
    process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    await clickWord('#one', 'residence')
    window.dispatchEvent(new Event('pagehide'))

    expect(sent.some(m => m.type === 'readingDocumentChanged')).toBe(true)
    expect(await send({ action: 'getReadingDocument' })).toEqual({
      bookKey: BOOK,
      sourceUrl: BOOK,
    })
    for (const type of [
      'recordReadingPosition',
      'flushReadingPositions',
      'openReadingPosition',
      'resumeReadingPosition',
      'clearReadingPositionHandoff',
    ]) {
      expect(sent.filter(m => m.type === type)).toEqual([])
    }
  })
})
