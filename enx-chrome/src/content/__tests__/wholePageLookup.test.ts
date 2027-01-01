// #563 (adr-034 amendment): short pages whose article node is short, or that
// have none at all, still enable. A page no selector recognises is the whole
// page: selection lookup only, no click lookup, highlights or reading
// (adr-034, 2026-11-07). These tests load the real content script against a
// jsdom page and a fake background.

import { deferred } from '@/test/deferred'
import { IDLE_FLUSH_MS } from '@/content/readingTracker'
import {
  clickWordIn as clickWord,
  installPageStubs,
  LIVE_ID,
  holdArticleChoiceRead,
  loadContentScript,
  loadSpaScript,
  lookupAnswer,
  PAGE_BOX,
  settle,
  spaSettle,
  standDownContentScripts,
  textHolding,
} from '@/test/contentPageDriver'
import { showAllObserved } from '@/test/fakeIntersectionObserver'

jest.mock('@/config/env')

installPageStubs()

type Message = { type?: string; action?: string; sentence?: string }
type Callback = (response: unknown) => void

let sent: Message[]
let access: 'signed-in' | 'anonymous'

const respond = (message: Message & { word?: string }): unknown => {
  switch (message.type) {
    case 'learningAccess':
      return { access }
    case 'getReviewWords':
      return {
        success: true,
        reviewWords: [
          ['fox', 1],
          ['dog', 1],
          ['conrad', 1],
        ],
      }
    case 'getOneWord':
      return lookupAnswer(message.word ?? 'fox')
    case 'shouldAutoEnable':
      return { success: true, autoEnable: false }
    default:
      return { success: true }
  }
}

const overlays = () => document.querySelectorAll('#enx-anchored-overlay')
const closeOverlays = () => overlays().forEach(overlay => overlay.remove())

// Selects `text` under `selector` and releases the mouse on its element.
const selectText = async (selector: string, text: string) => {
  const node = textHolding(selector, text)
  const start = node.data.indexOf(text)
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, start + text.length)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  node.parentElement!.dispatchEvent(
    new MouseEvent('mouseup', { bubbles: true })
  )
  await settle()
}

const selectionButtons = () =>
  document.querySelectorAll('.enx-selection-translate-button')

const popoverWord = () =>
  overlays()[0]?.shadowRoot?.querySelector(
    '[data-testid="word-popover-header"]'
  )?.textContent

// Every underlined word, across review buckets.
const underlined = (): string[] => {
  const out: string[] = []
  for (const [name, highlight] of CSS.highlights) {
    if (!name.startsWith('enx-hl-')) continue
    for (const range of highlight as unknown as Iterable<Range>) {
      out.push(range.toString())
    }
  }
  return out
}

// Every element reads as half scrolled past, so a live reading session would
// credit words on its first scroll note; jsdom's zero-height boxes never do.
const giveElementsABox = () =>
  jest
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockReturnValue({ ...PAGE_BOX.toJSON(), top: -500 } as DOMRect)

const progressReports = () =>
  sent.filter(m => m.type === 'reportReadingProgress')

// English prose exactly `length` characters long.
const prose = (length: number) => {
  const sentence = 'The reader turns another page of the long story. '
  return sentence.repeat(Math.ceil(length / sentence.length)).slice(0, length)
}

const TITLE_PAGE = `
  <header><nav><ul><li><a href="/">Standard Ebooks</a></li><li><a href="/ebooks">Ebooks</a></li></ul></nav></header>
  <main>
    <section id="titlepage">
      <h1>Short Fiction</h1>
      <p>By <b>Joseph Conrad</b>.</p>
    </section>
  </main>
  <footer><a href="/about">About</a></footer>`

beforeEach(() => {
  sent = []
  access = 'signed-in'
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: Callback) => {
      sent.push(message)
      if (callback) callback(respond(message))
    }
  )
})

afterEach(() => {
  standDownContentScripts()
  delete (window as { navigation?: unknown }).navigation
  CSS.highlights.clear()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

// adr-034 2026-11-07: InfoQ's homepage has no .article__data; its Trending
// tabs are <li aria-selected> with no role, switched by a document listener.
const INFOQ_HOME = `
  <main>
    <div class="tab__switcher">
      <ul>
        <li aria-selected="true">1 week</li>
        <li id="month" aria-selected="false">1 month</li>
        <li aria-selected="false">6 months</li>
      </ul>
    </div>
    <section><p>The quick brown fox jumps over the lazy dog. ${prose(800)}</p></section>
  </main>`

describe('the InfoQ homepage (whole page)', () => {
  it('a click on a Trending tab opens no popover and reaches the page', async () => {
    document.body.innerHTML = INFOQ_HOME
    const pageClicks: MouseEvent[] = []
    const onDocumentClick = (event: MouseEvent) => pageClicks.push(event)
    document.addEventListener('click', onDocumentClick)
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })

    await clickWord('#month', 'month')
    document.removeEventListener('click', onDocumentClick)

    expect(overlays()).toHaveLength(0)
    expect(pageClicks).toHaveLength(1)
    expect(pageClicks[0].defaultPrevented).toBe(false)
  })
})

describe('a Standard Ebooks title page (whole page)', () => {
  beforeEach(() => {
    document.body.innerHTML = TITLE_PAGE
  })

  it('enables, and both the heading and the byline can be looked up by selection', async () => {
    const send = await loadContentScript()

    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })

    await selectText('h1', 'Fiction')
    expect(popoverWord()).toContain('Fiction')
    closeOverlays()
    await selectText('b', 'Conrad')
    expect(popoverWord()).toContain('Conrad')
  })

  it('a single click on a word opens no popover', async () => {
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })

    await clickWord('b', 'Conrad')

    expect(overlays()).toHaveLength(0)
  })

  it('paints no highlight on a review word', async () => {
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    showAllObserved()

    expect(underlined()).toEqual([])
  })

  it('counts no reading', async () => {
    giveElementsABox()
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    await clickWord('b', 'Conrad')
    window.dispatchEvent(new Event('pagehide'))

    expect(progressReports()).toEqual([])
  })

  it('sends "By Joseph Conrad." as the sentence of a selected Conrad', async () => {
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    await selectText('b', 'Conrad')

    const button = overlays()[0].shadowRoot!.querySelector(
      '[data-testid="word-popover-sentence-translation"]'
    ) as HTMLButtonElement
    button.click()
    await settle()

    expect(sent.find(m => m.type === 'openSentencePanel')?.sentence).toBe(
      'By Joseph Conrad.'
    )
  })
})

const confirmArticle = async (selector: string) => {
  const node = document.querySelector(selector)!
  node.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
  node.dispatchEvent(
    new MouseEvent('click', { bubbles: true, cancelable: true })
  )
  await settle()
}

const CHINESE_PROSE = '读者翻开书页继续阅读这个故事'

const expectTranslation = async (text: string, selector = '#lead') => {
  await selectText(selector, text)
  const button = selectionButtons()[0]?.shadowRoot?.querySelector('button')
  expect(button).toBeDefined()
  button!.click()
  await settle()
  expect(sent).toContainEqual(
    expect.objectContaining({ type: 'openSentencePanel', sentence: text })
  )
}

const flushReading = () => window.dispatchEvent(new Event('pagehide'))

describe('learning mode on readable text', () => {
  it.each([
    ['mixed', CHINESE_PROSE, 'dog'],
    ['Chinese-only', CHINESE_PROSE, ''],
    ['English', 'The reader turns another page.', 'dog'],
  ])('enables on a %s article and dispatches reading actions', async (_, prose, word) => {
    document.body.innerHTML = `<article><p id="lead">${prose}</p>${word ? `<p id="english">The dog waits.</p>` : ''}</article>`
    giveElementsABox()
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    if (word) {
      await clickWord('#english', word)
      expect(sent).toContainEqual(
        expect.objectContaining({ type: 'getOneWord', word })
      )
    }
    if (prose === CHINESE_PROSE) {
      expect(await clickWord('#lead', prose)).toBe(true)
    }
    if (prose === CHINESE_PROSE) await expectTranslation(prose)
    else {
      await selectText('#english', word)
      expect(popoverWord()).toContain(word)
    }
    flushReading()
    await send({ action: 'enxStop' })
    if (word) {
      expect(progressReports()).toHaveLength(1)
    } else {
      expect(sent).not.toContainEqual(
        expect.objectContaining({ type: 'prefetchDefinitions' })
      )
      expect(progressReports()).toEqual([])
    }
  })

  it('translates Chinese prose directly under body with selection-only features', async () => {
    document.body.innerHTML = CHINESE_PROSE
    giveElementsABox()
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    await expectTranslation(CHINESE_PROSE, 'body')
    showAllObserved()
    expect(underlined()).toEqual([])
    flushReading()
    await send({ action: 'enxStop' })
    expect(sent.map(m => m.type)).not.toContain('prefetchDefinitions')
    expect(progressReports()).toEqual([])
  })
})

describe.each(['SPA navigation', 'Choose article', 'Use automatic'])(
  '%s rebuild',
  path => {
    it.each([false, true])('processes the new article (mixed: %s)', async mixed => {
      const original = '<article id="original">The fox runs.</article>'
      const replacement = `<p id="lead">${CHINESE_PROSE}</p>${mixed ? '<p id="english">The dog waits.</p>' : ''}`
      document.body.innerHTML = original
      if (path === 'Use automatic') {
        ;(chrome.storage.local.get as jest.Mock).mockImplementation(async key =>
          key === `articleChoice:${location.hostname}` ? { [key]: '#original' } : {}
        )
      }
      giveElementsABox()
      const { send, navigation } = path === 'SPA navigation'
        ? await loadSpaScript()
        : { send: await loadContentScript(), navigation: undefined }
      expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
      expect(progressReports()).toEqual([])
      const runStart = sent.length

      if (navigation) {
        document.body.innerHTML = `<article>${replacement}</article>`
        navigation.navigate('http://localhost/?article=2')
        await spaSettle()
      } else if (path === 'Choose article') {
        document.body.insertAdjacentHTML('beforeend', `<main id="chosen">${replacement}</main>`)
        expect(await send({ action: 'chooseArticle' })).toMatchObject({ success: true })
        await confirmArticle('#chosen')
      } else {
        document.body.innerHTML = `<article>${replacement}</article><div id="original">The fox runs.</div>`
        expect(await send({ action: 'useAutomaticArticle' })).toMatchObject({ success: true })
      }

      expect(sent.slice(runStart)).toContainEqual({
        type: 'learningModeStatus', status: { status: 'ready' },
      })
      if (mixed) {
        await clickWord('#english', 'dog')
        expect(sent.slice(runStart)).toContainEqual(
          expect.objectContaining({ type: 'getOneWord', word: 'dog' })
        )
      }
      await expectTranslation(CHINESE_PROSE)
      flushReading()
      await send({ action: 'enxStop' })
      if (!mixed) {
        expect(sent.slice(runStart).map(m => m.type)).not.toContain('prefetchDefinitions')
        expect(progressReports()).toEqual([
          expect.objectContaining({ delta: expect.objectContaining({ wordsRead: 2 }) }),
        ])
      }
    })
  }
)

describe('a whole-page lookup area', () => {
  it.each([
    ['blank', '  <div> </div>'],
    ['link-only', '<nav><a href="/a">Home page</a> <a href="/b">About us</a></nav>'],
    ['widget-only', '<div role="button"><p>Hello fox world.</p></div>'],
    ['Chinese link-only', `<a href="/a">${CHINESE_PROSE}</a>`],
    ['Chinese widget-only', `<div role="button">${CHINESE_PROSE}</div>`],
  ])('fails with no-words on a %s page', async (_, html) => {
    document.body.innerHTML = html
    const send = await loadContentScript()

    expect(await send({ action: 'enxRun' })).toMatchObject({
      success: false,
      reason: 'no-words',
    })
  })

  it('looks words up but counts no reading', async () => {
    document.body.innerHTML = `<div><p id="short">The quick brown fox jumps over the lazy dog.</p></div>`
    giveElementsABox()
    const send = await loadContentScript()

    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    await selectText('#short', 'dog')
    expect(overlays()).toHaveLength(1)
    window.dispatchEvent(new Event('pagehide'))

    expect(progressReports()).toEqual([])
  })

  it('paragraphs directly under body are whole page and count no reading', async () => {
    document.body.innerHTML = `<p id="long">The quick brown fox jumps over the lazy dog. ${prose(600)}</p>`
    giveElementsABox()
    const send = await loadContentScript()

    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    await clickWord('#long', 'dog')
    expect(overlays()).toHaveLength(0)
    await selectText('#long', 'dog')
    expect(overlays()).toHaveLength(1)
    window.dispatchEvent(new Event('pagehide'))

    expect(progressReports()).toEqual([])
  })

  it('reports the article read before it once, then nothing from clicks, scrolls or timers', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
    const tick = async () => {
      for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(1)
    }
    document.body.innerHTML =
      `<article><p id="lead">The quick brown fox jumps over the lazy dog.</p>` +
      `<p id="rest">${prose(600)}</p></article>`
    const send = await loadContentScript()
    const enabled = send({ action: 'enxRun' })
    await tick()
    expect(await enabled).toMatchObject({ success: true })
    await clickWord('#lead', 'dog', tick)
    const stopped = send({ action: 'enxStop' })
    await tick()
    await stopped
    expect(progressReports()).toEqual([])

    // The next page no selector recognises.
    document.body.innerHTML = `<div><p id="lead">The quick brown fox jumps over the lazy dog.</p></div>`
    const reenabled = send({ action: 'enxRun' })
    await tick()
    expect(await reenabled).toMatchObject({ success: true })
    expect(progressReports()).toHaveLength(1)

    await clickWord('#lead', 'fox', tick)
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('pagehide'))
    document.dispatchEvent(new Event('visibilitychange'))
    await jest.advanceTimersByTimeAsync(IDLE_FLUSH_MS * 2)

    expect(progressReports()).toHaveLength(1)
  })
})

describe('an article a selector recognises', () => {
  beforeEach(() => {
    document.body.innerHTML = `<main><article><p id="a">The quick brown fox jumps over the lazy dog. ${prose(600)}</p></article></main>`
  })

  it('a click on a word opens its popover', async () => {
    const send = await loadContentScript()
    await send({ action: 'enxRun' })

    await clickWord('#a', 'dog')

    expect(popoverWord()).toContain('dog')
  })

  it('paints review words', async () => {
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    showAllObserved()

    expect(underlined().sort()).toEqual(['dog', 'fox'])
  })

  it('counts reading', async () => {
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    await clickWord('#a', 'dog')
    window.dispatchEvent(new Event('pagehide'))

    expect(progressReports()).toHaveLength(1)
  })
})

const page = (attributes: string) => `
  <article>
    <p id="plain">The plain fox runs.</p>
    <p><span id="boxed" ${attributes}>A boxed dog sits.</span></p>
  </article>`

describe('lookup exclusions on a default-adapter page', () => {
  it.each([
    ['role="button"'],
    ['role="link"'],
    ['role="tab"'],
    ['contenteditable'],
    ['contenteditable="true"'],
  ])('a word inside [%s] is neither clickable nor highlighted', async attr => {
    document.body.innerHTML = page(attr)
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    showAllObserved()

    await clickWord('#boxed', 'dog')

    expect(overlays()).toHaveLength(0)
    expect(underlined()).toEqual(['fox'])
  })

  it('a word inside [contenteditable="false"] is clickable and highlighted', async () => {
    document.body.innerHTML = page('contenteditable="false"')
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    showAllObserved()

    await clickWord('#boxed', 'dog')

    expect(overlays()).toHaveLength(1)
    expect(underlined().sort()).toEqual(['dog', 'fox'])
  })

  it.each([
    [
      'on a link enclosing the article',
      '<a href="/story"><article>Hello fox world.</article></a>',
    ],
    [
      'on the article root',
      '<article contenteditable="true">Hello fox world.</article>',
    ],
    [
      'on an ancestor outside the article',
      '<div role="button"><article>Hello fox world.</article></div>',
    ],
  ])(
    'an exclusion %s leaves its text unclickable and unhighlighted',
    async (_name, html) => {
      document.body.innerHTML = html
      document
        .querySelector('a')
        ?.addEventListener('click', event => event.preventDefault())
      const send = await loadContentScript()
      await send({ action: 'enxRun' })
      showAllObserved()

      await clickWord('body', 'fox')

      expect(overlays()).toHaveLength(0)
      expect(underlined()).toEqual([])
    }
  )
})

describe('selection lookup exclusions (#664)', () => {
  describe('on a default-adapter page', () => {
    it('selecting a plain word opens its popover', async () => {
      document.body.innerHTML = page('')
      const send = await loadContentScript()
      await send({ action: 'enxRun' })

      await selectText('#plain', 'fox')

      expect(popoverWord()).toContain('fox')
    })

    it('looks up a selected compound under its ASCII spelling', async () => {
      document.body.innerHTML = `<article><p>${prose(200)}</p><p id="compound">A well‑known fact.</p></article>`
      const send = await loadContentScript()
      await send({ action: 'enxRun' })

      await selectText('#compound', 'well‑known')

      expect(sent).toContainEqual(
        expect.objectContaining({ type: 'getOneWord', word: 'well-known' })
      )
      expect(window.getSelection()?.toString()).toBe('well‑known')
    })

    it.each([['contenteditable'], ['role="button"'], ['role="link"']])(
      'selecting a word inside [%s] opens nothing',
      async attr => {
        document.body.innerHTML = page(attr)
        const send = await loadContentScript()
        await send({ action: 'enxRun' })

        await selectText('#boxed', 'dog')

        expect(overlays()).toHaveLength(0)
      }
    )

    it.each([
      ['a phrase', 'A boxed dog'],
      ['a sentence', 'A boxed dog sits.'],
      ['an over-long selection', prose(1001)],
    ])(
      'selecting %s inside [contenteditable] shows no button or hint',
      async (_name, text) => {
        document.body.innerHTML = `<article><p>${prose(200)}</p><p id="boxed" contenteditable>${text}</p></article>`
        const send = await loadContentScript()
        await send({ action: 'enxRun' })

        await selectText('#boxed', text)

        expect(selectionButtons()).toHaveLength(0)
        expect(overlays()).toHaveLength(0)
      }
    )

    it.each([['input'], ['textarea']])(
      'selecting a word in an <%s> opens nothing',
      async tag => {
        document.body.innerHTML = `<article><p>${prose(200)}</p><div id="box"><${tag} id="field"></${tag}></div></article>`
        const field = document.querySelector<HTMLInputElement>('#field')!
        field.value = 'superseded'
        const send = await loadContentScript()
        await send({ action: 'enxRun' })
        // What Chrome reports for a double-click in a text field: the field's
        // text, at a collapsed point in the field's parent.
        const box = document.querySelector('#box')!
        const range = document.createRange()
        range.setStart(box, 0)
        const selection = jest.spyOn(window, 'getSelection').mockReturnValue({
          toString: () => 'superseded',
          rangeCount: 1,
          isCollapsed: true,
          anchorNode: box,
          anchorOffset: 0,
          focusNode: box,
          focusOffset: 0,
          getRangeAt: () => range,
        } as unknown as Selection)

        field.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        await settle()
        selection.mockRestore()

        expect(overlays()).toHaveLength(0)
      }
    )

    it('selecting a word inside a link still opens its popover', async () => {
      document.body.innerHTML = `<article><p>The <a href="/fox">quick fox</a> runs.</p></article>`
      const send = await loadContentScript()
      await send({ action: 'enxRun' })

      await selectText('a', 'fox')

      expect(popoverWord()).toContain('fox')
    })
  })

  describe('on an adapter without lookupExcludedSelectors (RSSX, like X)', () => {
    const loadOnRssx = () =>
      loadContentScript({ rssxOrigins: [window.location.origin] })

    it('selecting a word inside [contenteditable] opens nothing', async () => {
      document.body.innerHTML = page('contenteditable')
      const send = await loadOnRssx()
      await send({ action: 'enxRun' })

      await selectText('#boxed', 'dog')

      expect(overlays()).toHaveLength(0)
    })

    it('selecting a word inside [role="link"] opens its popover', async () => {
      document.body.innerHTML = page('role="link"')
      const send = await loadOnRssx()
      await send({ action: 'enxRun' })

      await selectText('#boxed', 'dog')

      expect(popoverWord()).toContain('dog')
    })
  })
})

describe('manual article choice (#715)', () => {
  it('a saved choice overrides the built-in article and supplies click lookup and highlights', async () => {
    document.body.innerHTML =
      '<article>Automatic fox article.</article><main id="chosen"><p id="lead">The dog runs.</p></main>'
    ;(chrome.storage.local.get as jest.Mock).mockImplementation(
      async (key: string) =>
        key.startsWith('articleChoice:') ? { [key]: '#chosen' } : {}
    )
    const send = await loadContentScript()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    showAllObserved()
    expect(underlined()).toEqual(['dog'])
    await clickWord('#lead', 'dog')
    expect(popoverWord()).toContain('dog')
    window.dispatchEvent(new Event('pagehide'))
    expect(progressReports()).toHaveLength(1)
    expect(await send({ action: 'getArticleChoice' })).toMatchObject({
      choice: { source: 'your-choice', saved: true },
    })
  })
})

describe('getFeedbackContext (ADR-076)', () => {
  it('names the adapter and an automatic article while learning mode is on', async () => {
    document.body.innerHTML = '<article><p>The fox runs.</p></article>'
    const send = await loadContentScript()
    await send({ action: 'enxRun' })

    expect(await send({ action: 'getFeedbackContext' })).toEqual({
      learningMode: true,
      adapter: 'default',
      articleSource: 'auto',
    })
  })

  it('names the RSSX adapter on an RSSX page', async () => {
    document.body.innerHTML = '<article><p>The fox runs.</p></article>'
    const send = await loadContentScript({
      rssxOrigins: [window.location.origin],
    })
    await send({ action: 'enxRun' })

    expect(await send({ action: 'getFeedbackContext' })).toMatchObject({
      adapter: 'rssx',
      articleSource: 'auto',
    })
  })

  it('leaves the adapter out when the user chose the article', async () => {
    document.body.innerHTML =
      '<article>Automatic fox article.</article><main id="chosen"><p>The dog runs.</p></main>'
    ;(chrome.storage.local.get as jest.Mock).mockImplementation(
      async (key: string) =>
        key.startsWith('articleChoice:') ? { [key]: '#chosen' } : {}
    )
    const send = await loadContentScript()
    await send({ action: 'enxRun' })

    expect(await send({ action: 'getFeedbackContext' })).toEqual({
      learningMode: true,
      articleSource: 'user',
    })
  })

  it('sends only learningMode while learning mode is off', async () => {
    document.body.innerHTML = '<article><p>The fox runs.</p></article>'
    const send = await loadContentScript()

    expect(await send({ action: 'getFeedbackContext' })).toEqual({
      learningMode: false,
    })
  })
})

it('pauses learning mode for picking and Esc restores the old area', async () => {
  document.body.innerHTML =
    '<article><p id="lead">A fox runs.</p></article><main id="new">The dog waits.</main>'
  const send = await loadContentScript()
  await send({ action: 'enxRun' })
  expect(await send({ action: 'chooseArticle' })).toMatchObject({
    success: true,
  })
  showAllObserved()
  expect(underlined()).toEqual([])
  expect(document.querySelector('#enx-article-picker')).not.toBeNull()
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
  )
  await settle()
  showAllObserved()
  expect(underlined()).toEqual(['fox'])
  expect(await send({ action: 'getArticleChoice' })).toMatchObject({
    choice: { source: 'automatic', saved: false },
  })
})

it('confirmation replaces the saved region, restarts learning, and consumes the confirming click', async () => {
  document.body.innerHTML =
    '<article>Automatic fox article.</article><main id="new"><p id="lead">The dog waits.</p></main>'
  const send = await loadContentScript()
  await send({ action: 'enxRun' })
  await send({ action: 'chooseArticle' })
  await confirmArticle('#new')
  expect(overlays()).toHaveLength(0)
  showAllObserved()
  expect(underlined()).toEqual(['dog'])
  expect(chrome.storage.local.set).toHaveBeenCalledWith({
    [`articleChoice:${location.hostname}`]: '[id="new"]',
  })
  await clickWord('#lead', 'dog')
  expect(popoverWord()).toContain('dog')
  await send({ action: 'useAutomaticArticle' })
  showAllObserved()
  expect(underlined()).toEqual(['fox'])
})

it('explains a page-only choice on the page and clears the previous hostname rule', async () => {
  document.body.innerHTML =
    '<div class="css-a1b2c3">A dog waits.</div><div>A fox runs.</div>'
  ;(chrome.storage.local.get as jest.Mock).mockImplementation(
    async (key: string) =>
      key.startsWith('articleChoice:') ? { [key]: '#old' } : {}
  )
  const send = await loadContentScript()
  await send({ action: 'chooseArticle' })
  const node = document.querySelector('body > div')!
  node.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
  node.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settle()
  expect(await send({ action: 'getArticleChoice' })).toMatchObject({
    choice: { source: 'your-choice', saved: false },
  })
  expect(chrome.storage.local.remove).toHaveBeenCalledWith(
    `articleChoice:${location.hostname}`
  )
  expect(
    document.querySelector('#enx-article-choice-notice')?.shadowRoot
      ?.textContent
  ).toContain('This page only')
})

it('a failed local choice read does not prevent automatic learning mode', async () => {
  document.body.innerHTML = '<article>The fox waits.</article>'
  ;(chrome.storage.local.get as jest.Mock).mockImplementation(
    async (key: string) => {
      if (key.startsWith('articleChoice:'))
        throw new Error('Storage unavailable')
      return {}
    }
  )
  const send = await loadContentScript()
  expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
  showAllObserved()
  expect(underlined()).toEqual(['fox'])
})

it.each(['enxStop', 'accountChanged', 'sessionExpired'])(
  '%s abandons the picker without letting Esc resume learning mode',
  async action => {
    document.body.innerHTML = '<article>The fox waits.</article>'
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    await send({ action: 'chooseArticle' })
    await send({ action })
    expect(document.querySelector('#enx-article-picker')).toBeNull()
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
    await settle()
    showAllObserved()
    expect(underlined()).toEqual([])
  }
)

it.each([
  ['chooseArticle', 'enxStop'],
  ['chooseArticle', 'enxRun'],
  ['useAutomaticArticle', 'accountChanged'],
  ['useAutomaticArticle', 'sessionExpired'],
])(
  '%s cannot continue after %s during saved-choice loading',
  async (action, cancel) => {
    ;(chrome.storage.local.remove as jest.Mock).mockClear()
    const held = holdArticleChoiceRead()
    const send = await loadContentScript()
    const run = send({ action: 'enxRun' })
    const choice = send({ action })
    const replacement = send({ action: cancel })
    held.resolve({})
    await Promise.all([run, choice, replacement])
    expect(document.querySelector('#enx-article-picker')).toBeNull()
    expect(chrome.storage.local.remove).not.toHaveBeenCalled()
    expect(await send({ action: 'getPageInfo' })).toMatchObject({
      isEnxEnabled: cancel === 'enxRun',
    })
  }
)

it.each([
  ['confirm', 'accountChanged'],
  ['confirm', 'enxRun'],
  ['confirm', 'enxStop'],
  ['useAutomaticArticle', 'accountChanged'],
  ['useAutomaticArticle', 'enxRun'],
  ['useAutomaticArticle', 'enxStop'],
])(
  '%s pauses immediately and cannot resume after %s during persistence',
  async (action, cancel) => {
    document.body.innerHTML = '<article id="picked">The fox waits.</article>'
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    const held = deferred<void>()
    const storage =
      action === 'confirm'
        ? chrome.storage.local.set
        : chrome.storage.local.remove
    ;(storage as jest.Mock).mockReturnValueOnce(held.promise)
    let pending: Promise<unknown>
    if (action === 'confirm') {
      await send({ action: 'chooseArticle' })
      pending = confirmArticle('#picked')
    } else {
      pending = send({ action })
    }
    await settle()
    expect(await send({ action: 'getPageInfo' })).toMatchObject({
      isEnxEnabled: false,
    })
    await send({ action: cancel })
    const before = sent.length
    held.resolve()
    await pending
    await settle()
    showAllObserved()
    expect(underlined()).toEqual(cancel === 'enxRun' ? ['fox'] : [])
    expect(
      sent.slice(before).filter(m => m.type === 'learningModeStatus')
    ).toEqual([])
    expect(await send({ action: 'getPageInfo' })).toMatchObject({
      isEnxEnabled: cancel === 'enxRun',
    })
  }
)

it.each(['signed-in', 'anonymous'] as const)(
  'first sign-in during automatic choice persistence after a %s run',
  async initialAccess => {
    access = initialAccess
    document.body.innerHTML = '<article>The fox waits.</article>'
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    const held = deferred<void>()
    ;(chrome.storage.local.remove as jest.Mock).mockReturnValueOnce(held.promise)
    const pending = send({ action: 'useAutomaticArticle' })
    await settle()
    access = 'signed-in'
    await send({ action: 'firstSignIn' })
    held.resolve()
    await pending
    await settle()
    expect(await send({ action: 'getPageInfo' })).toMatchObject({
      isEnxEnabled: initialAccess === 'signed-in',
    })
    await send({ action: 'chooseArticle' })
    await send({ action: 'firstSignIn' })
    expect(document.querySelector('#enx-article-picker')).not.toBeNull()
  }
)
