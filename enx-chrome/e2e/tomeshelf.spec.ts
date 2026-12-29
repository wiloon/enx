// ADR-088 / #907: tomeshelf SPA rebuild, late recognition, and badge stay on
// after an in-page document change.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { scaled } from './timeout-scale'
import type { Page } from '@playwright/test'
import { loginAvailable, LOGIN_SKIP_REASON, FIXTURE_ORIGIN } from './auth'
import { expect, test } from './fixtures'
import {
  clickWord,
  afterNextFrames,
  enableLearningMode,
  enableHoverSentenceTranslate,
  getHighlightedWords,
  mockBackendFetch,
  openSidePanel,
  reviewWordsRequests,
  setHighlightPref,
  readingPositionPuts,
  readLegacyBook,
  seedLegacyPosition,
  waitForContentScript,
} from './helpers'

const paginatedPath = '/tomeshelf-paginated.html'
const translation = 'A marsh bird takes flight.'

const registeredWords = async (page: Page) =>
  (await getHighlightedWords(page)).map(word => word.text)

async function openPaginated(page: Page, extensionId: string, query = '') {
  await mockBackendFetch(page.context(), {
    wordData: { Id: 'w-stub', LoadCount: 3, Known: false },
    reviewWords: [
      'fox',
      'robin',
      'flies',
      'crane',
      'badger',
      'zebra',
      'cat',
    ].map(word => [word, 1]),
    sentenceReply: { chinese: translation },
  })
  await page.goto(paginatedPath + query)
  await enableLearningMode(page, extensionId)
  await waitForContentScript(page, { emptyReviewList: true })
}

async function expectFlexGeometry(page: Page, overflowing: boolean) {
  const geometry = await page
    .locator('#tomeshelf-content')
    .evaluate(article => ({
      blockSize: article.computedStyleMap().get('block-size')?.toString(),
      overflowing: article.scrollWidth > article.clientWidth,
    }))
  expect(geometry).toEqual({ blockSize: 'auto', overflowing })
}

test('recognizes constrained auto-sized columns through the viewport watcher', async ({
  page,
}) => {
  const source = readFileSync(
    resolve('src/content/tomeshelfPaintViewport.ts'),
    'utf8'
  )
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  })
  for (const [query, expected] of [
    ['?flex&restored', true],
    ['?flex&wide', true],
    ['?flex&unconstrained', false],
    ['?flex&wrapper&auto-minimum', false],
  ] as const) {
    await page.goto(paginatedPath + query)
    if (expected) await expectFlexGeometry(page, !query.includes('wide'))
    if (query.includes('auto-minimum')) {
      const geometry = await page
        .locator('#tomeshelf-content')
        .evaluate(article => ({
          minimum: getComputedStyle(article).minHeight,
          growsBeyondParent:
            article.clientHeight > article.parentElement!.clientHeight,
        }))
      expect(geometry).toEqual({ minimum: 'auto', growsBeyondParent: true })
    }
    const box = await page.evaluate(source => {
      const exports =
        {} as typeof import('../src/content/tomeshelfPaintViewport')
      new Function('exports', source)(exports)
      let box: unknown
      const stop = exports.watchTomeshelfPaintViewport(
        document.querySelector('#tomeshelf-content')!,
        value => {
          box = value
        }
      )
      stop()
      return box
    }, outputText)
    if (expected) expect(box, query).toBeTruthy()
    else expect(box, query).toBeNull()
  }
})

async function expectUnderline(page: Page, word: string, bucket = 1) {
  await afterNextFrames(page)
  const range = await page
    .locator('#tomeshelf-content p')
    .filter({ hasText: word })
    .first()
    .evaluateHandle((paragraph, word) => {
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = node.textContent!.indexOf(word)
        if (start < 0) continue
        const range = new Range()
        range.setStart(node, start)
        range.setEnd(node, start + word.length)
        return range
      }
      throw new Error(`Missing fixture word: ${word}`)
    }, word)
  const clip = await range.evaluate(range => {
    const { x, y, width, height } = range.getBoundingClientRect()
    return {
      x: Math.floor(x),
      y: Math.floor(y),
      width: Math.ceil(width),
      height: Math.ceil(height) + 2,
    }
  })
  const name = `enx-hl-${bucket}`
  // Hide the production underline without changing its registry. Paint the
  // independently located reference range using the same bucket's CSS.
  const style = await page.evaluateHandle(name => {
    const rules = document.querySelector<HTMLStyleElement>(
      'style[data-enx-highlight-styles]'
    )!.sheet!.cssRules
    const rule = Array.from(rules).find(rule =>
      rule.cssText.startsWith(`::highlight(${name})`)
    )!
    const style = document.createElement('style')
    style.textContent =
      rule.cssText.replace(name, 'e2e-reference') +
      `::highlight(${name}) { text-decoration-line: none !important; }`
    return document.head.appendChild(style)
  }, name)
  const plain = await page.screenshot({ clip })
  await range.evaluate(range =>
    CSS.highlights.set('e2e-reference', new Highlight(range))
  )
  const painted = await page.screenshot({ clip })
  await style.evaluate(style => {
    CSS.highlights.delete('e2e-reference')
    style.remove()
  })
  await style.dispose()
  await range.dispose()
  expect(
    painted.equals(plain),
    `${word} reference underline changes pixels`
  ).toBe(false)
  await expect
    .poll(async () => (await page.screenshot({ clip })).equals(painted), {
      message: `${word} matches the independently painted underline`,
    })
    .toBe(true)
}

async function expectMarkerRanges(page: Page, words: string[]) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const marker = document.querySelector('[data-tomeshelf-page-start]')!
        const tail = marker.nextSibling
        const ranges = Array.from(CSS.highlights)
          .filter(([name]) => name.startsWith('enx-hl-'))
          .flatMap(([, highlight]) => Array.from(highlight))
        return {
          tail: ranges
            .filter(range => range.startContainer === tail)
            .map(range => range.toString())
            .sort(),
          valid: ranges.every(
            range =>
              range.startContainer.isConnected &&
              range.startContainer.nodeType === Node.TEXT_NODE &&
              range.startContainer === range.endContainer &&
              /^[a-z]+$/i.test(range.toString()) &&
              !/[a-z]/i.test(
                range.startContainer.textContent?.[range.startOffset - 1] ?? ''
              ) &&
              !/[a-z]/i.test(
                range.endContainer.textContent?.[range.endOffset] ?? ''
              )
          ),
        }
      })
    )
    .toEqual({ tail: [...words].sort(), valid: true })
}

async function badgeText(
  page: import('@playwright/test').Page,
  extensionId: string,
  tabUrl: string
): Promise<string> {
  const popup = await page.context().newPage()
  await popup.goto(`chrome-extension://${extensionId}/popup.html`)
  await popup.waitForLoadState('domcontentloaded')
  const text = await popup.evaluate(async url => {
    const tabs = await chrome.tabs.query({})
    const tab = tabs.find(t => t.url === url || t.url?.startsWith(url))
    if (!tab?.id) return ''
    return chrome.action.getBadgeText({ tabId: tab.id })
  }, tabUrl)
  await popup.close()
  return text
}

const activeMarks = (page: Page) =>
  page.evaluate(() => {
    const clip = document.querySelector('#clip')!.getBoundingClientRect()
    return ['enx-active-sentence', 'enx-clicked-word'].map(name =>
      Array.from(CSS.highlights.get(name) ?? [], range => ({
        text: range.toString(),
        visible: Array.from((range as Range).getClientRects()).some(
          rect =>
            rect.width > 0 &&
            rect.height > 0 &&
            rect.left < clip.right &&
            rect.right > clip.left &&
            rect.top < clip.bottom &&
            rect.bottom > clip.top
        ),
      }))
    )
  })

async function resizeSpread(page: Page, wide: boolean, marker?: string) {
  await page.evaluate(
    ({ wide, marker }) => {
      document.querySelector<HTMLElement>('#clip')!.style.width = wide
        ? '480px'
        : '210px'
      document.querySelector<HTMLElement>('#tomeshelf-content')!.style.width =
        wide ? '480px' : '240px'
      if (marker) {
        ;(window as unknown as { placeMarker(word: string): void }).placeMarker(
          marker
        )
      }
    },
    { wide, marker }
  )
  await page.locator('#tomeshelf-content').evaluate(el => (el.scrollLeft = 480))
}

test.describe('tomeshelf EPUB reader (ADR-088)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('paints a visible review word after a horizontal turn', async ({
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await openPaginated(page, extensionId, '?wrapper')
    const article = page.locator('#tomeshelf-content')
    const contents = await article.innerHTML()
    const requests = await reviewWordsRequests(page.context())
    await page.locator('#forward').click()
    await expect(page.locator('#reader')).toHaveJSProperty('scrollLeft', 240)
    await expect(article).toHaveJSProperty('scrollLeft', 0)
    await afterNextFrames(page)
    await expectUnderline(page, 'robin')
    await expect
      .poll(() => registeredWords(page))
      .toEqual(['fox', 'robin', 'flies'])
    await page.locator('#forward').click()
    await expect
      .poll(() => registeredWords(page))
      .toEqual(['robin', 'flies', 'crane'])
    await page.locator('#back').click()
    await expect
      .poll(() => registeredWords(page))
      .toEqual(['fox', 'robin', 'flies'])
    for (let turn = 0; turn < 5; turn++) await page.locator('#forward').click()
    await expect(page.locator('#reader')).toHaveJSProperty('scrollLeft', 1440)
    await afterNextFrames(page)
    await expectUnderline(page, 'zebra')
    await expect.poll(() => registeredWords(page)).toEqual(['zebra'])
    expect(await article.innerHTML()).toBe(contents)
    expect(await reviewWordsRequests(page.context())).toEqual(requests)
  })

  test('refreshes split text ranges when the reader moves its page-start marker', async ({
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await openPaginated(page, extensionId, '?markers')
    const article = page.locator('#tomeshelf-content')
    const contents = await article.textContent()
    const requests = await reviewWordsRequests(page.context())
    await page.locator('#forward').click()
    await expect(article).toHaveJSProperty('scrollLeft', 240)
    await expectUnderline(page, 'robin')
    await expectMarkerRanges(page, ['robin'])
    await page.locator('#forward').click()
    await expectUnderline(page, 'flies')
    await clickWord(
      page,
      'heron',
      '#tomeshelf-content span:not([data-tomeshelf-page-start])'
    )
    await page.keyboard.press('Escape')
    await expectUnderline(page, 'heron', 2)
    await expectMarkerRanges(page, ['heron', 'flies'])
    await page.locator('#relocate').click()
    await expect(article).toHaveJSProperty('scrollLeft', 480)
    await expectUnderline(page, 'flies')
    await expectMarkerRanges(page, ['flies'])
    await page.locator('#back').click()
    await expectUnderline(page, 'robin')
    await page.locator('#forward').click()
    await expectUnderline(page, 'heron', 2)
    await expectMarkerRanges(page, ['heron', 'flies'])
    await setHighlightPref(page, extensionId, false)
    await expect.poll(() => registeredWords(page)).toEqual([])
    await page.locator('#forward').click()
    await setHighlightPref(page, extensionId, true)
    await expectUnderline(page, 'crane')
    await expectMarkerRanges(page, ['crane'])
    expect(await article.textContent()).toBe(contents)
    expect(await reviewWordsRequests(page.context())).toEqual(requests)
    for (let turn = 0; turn < 3; turn++) await page.locator('#forward').click()
    await expectUnderline(page, 'zebra')
    await expectMarkerRanges(page, ['zebra'])
    await expect.poll(() => registeredWords(page)).toEqual(['zebra'])
    await page.locator('#replace').click()
    await expect.poll(() => registeredWords(page)).toEqual(['cat'])
  })

  test('restores sentence and clicked word across resize and underline preference handoffs', async ({
    page,
    extensionId,
    context,
    signedIn: _signedIn,
  }) => {
    await openPaginated(page, extensionId, '?markers&restored&sentence-marks')
    await setHighlightPref(page, extensionId, false)
    await expect.poll(() => registeredWords(page)).toEqual([])
    // The fixture's page-start marker splits the clicked word's text node.
    await resizeSpread(page, true, 'heron')
    const panel = await openSidePanel(
      context,
      extensionId,
      paginatedPath + '?markers&restored&sentence-marks'
    )
    const popover = await clickWord(
      page,
      'heron',
      '#tomeshelf-content span:not([data-tomeshelf-page-start])'
    )
    await popover.getByTestId('word-popover-sentence-translation').click()
    await expect(panel.getByTestId('sidepanel-sentence')).toContainText(
      'The heron flies.'
    )
    await page.bringToFront()
    const marks = () => activeMarks(page)
    const expected = [
      [{ text: 'The heron flies.', visible: true }],
      [{ text: 'heron', visible: true }],
    ]
    await expect.poll(marks).toEqual(expected)
    const resizeAndCheck = async (wide: boolean) => {
      await resizeSpread(page, wide, wide ? 'heron' : 'flies')
      await expect.poll(marks).toEqual(expected)
    }
    await resizeAndCheck(false)
    await resizeAndCheck(true)
    await setHighlightPref(page, extensionId, true)
    await expect.poll(marks).toEqual(expected)
    await resizeAndCheck(false)
    await expectMarkerRanges(page, ['flies'])
    await setHighlightPref(page, extensionId, false)
    await expect.poll(() => registeredWords(page)).toEqual([])
    await expect.poll(marks).toEqual(expected)
    await resizeAndCheck(true)
    await setHighlightPref(page, extensionId, true)
    await resizeAndCheck(false)
    await expectMarkerRanges(page, ['flies'])

    // Pause frames in the content script's isolated world, leaving the
    // fixture's own frames and Playwright's polling free to run.
    await afterNextFrames(page)
    const cdp = await context.newCDPSession(page)
    const worlds: number[] = []
    cdp.on('Runtime.executionContextCreated', ({ context: world }) => {
      if (world.auxData?.type === 'isolated') worlds.push(world.id)
    })
    await cdp.send('Runtime.enable')
    let extensionWorld: number | undefined
    for (const contextId of worlds) {
      const { result } = await cdp.send('Runtime.evaluate', {
        contextId,
        expression: 'globalThis.chrome?.runtime?.id',
      })
      if (result.value === extensionId) extensionWorld = contextId
    }
    expect(extensionWorld).toBeDefined()
    const inContent = async (expression: string) => {
      const response = await cdp.send('Runtime.evaluate', {
        contextId: extensionWorld,
        expression,
        returnByValue: true,
      })
      expect(response.exceptionDetails).toBeUndefined()
      return response.result.value
    }
    await inContent(`(() => {
      const native = window.requestAnimationFrame;
      const queued = [];
      window.requestAnimationFrame = callback => queued.push(callback);
      window.enxReleaseFrames = () => {
        window.requestAnimationFrame = native;
        const count = queued.length;
        for (const callback of queued) callback(performance.now());
        return count;
      };
      window.enxPendingFrames = () => queued.length;
    })()`)
    try {
      await page.evaluate(() =>
        (window as unknown as { placeMarker(word: string): void }).placeMarker(
          'heron'
        )
      )
      await expect
        .poll(() => inContent('window.enxPendingFrames()'))
        .toBeGreaterThan(0)
      await page.keyboard.press('Shift')
      await expect.poll(marks).toEqual([[], []])
    } finally {
      expect(await inContent('window.enxReleaseFrames()')).toBeGreaterThan(0)
      await cdp.detach()
    }
    await expectMarkerRanges(page, ['heron', 'flies'])
    await expect.poll(marks).toEqual([[], []])
    await page.evaluate(() =>
      (window as unknown as { placeMarker(word: string): void }).placeMarker(
        'flies'
      )
    )
    await expectMarkerRanges(page, ['flies'])
    await expect.poll(marks).toEqual([[], []])
  })

  for (const entry of ['resume', 'hover'] as const) {
    test(`restores a sentence-only mark from ${entry} after marker resize`, async ({
      page,
      context,
      extensionId,
      signedIn: _signedIn,
    }) => {
      const query = '?markers&restored&sentence-marks'
      if (entry === 'hover') {
        await enableHoverSentenceTranslate(context, extensionId)
      }
      await openPaginated(page, extensionId, query)
      const prompt = page.getByTestId('reading-position-prompt')
      await resizeSpread(page, true)
      if (entry === 'resume') {
        await clickWord(
          page,
          'heron',
          '#tomeshelf-content p > span:not([data-tomeshelf-page-start])'
        )
        const bookKey = FIXTURE_ORIGIN + '/?enx-tomeshelf-book=pagination-fixture'
        const saved = () => readLegacyBook(context, bookKey)
        await expect.poll(() => readingPositionPuts(context)).toMatchObject([
          { bookKey, anchor: { sentence: 'The heron flies.', sourceUrl: page.url() } },
        ])
        await seedLegacyPosition(page, bookKey, 'The heron flies.')
        const initial = (await saved())!
        await page.reload()
        await enableLearningMode(page, extensionId)
        await waitForContentScript(page, { emptyReviewList: true })
        await expect
          .poll(async () => (await saved())!.touchedAt)
          .toBeGreaterThan(initial.touchedAt)
        await afterNextFrames(page)
        await expect(prompt).toHaveCount(0)
        await resizeSpread(page, true, 'heron')
        await clickWord(page, 'heron', '#tomeshelf-content p > span:not([data-tomeshelf-page-start])')
        await expect.poll(() => readingPositionPuts(context)).toHaveLength(2)
        await page.goto(paginatedPath + query + '&resume')
        await enableLearningMode(page, extensionId)
        await expect(prompt).toBeVisible()
        await resizeSpread(page, true, 'heron')
        await prompt.getByRole('button', { name: /continue reading/i }).click()
      } else {
        const panel = await openSidePanel(
          context,
          extensionId,
          paginatedPath + query
        )
        await page.bringToFront()
        await resizeSpread(page, true, 'heron')
        await expect.poll(() => registeredWords(page)).toContain('flies')
        const word = (await getHighlightedWords(page)).find(
          mark => mark.text === 'flies'
        )!
        await page.mouse.move(word.x, word.y)
        const button = page.locator('.enx-hover-sentence-translate-button')
        await expect(button).toBeVisible()
        await button.click()
        await expect(panel.getByTestId('sidepanel-sentence')).toContainText(
          'The heron flies.'
        )
        await page.bringToFront()
      }
      const expected = [[{ text: 'The heron flies.', visible: true }], []]
      await expect.poll(() => activeMarks(page)).toEqual(expected)
      await resizeSpread(page, false, 'flies')
      // A reader relayout can rebuild the paragraph's text nodes entirely.
      // Keep its content and page-start marker while invalidating live Ranges.
      await page.locator('#tomeshelf-content p').evaluate(paragraph => {
        paragraph.replaceChildren(
          ...Array.from(paragraph.childNodes, node => node.cloneNode(true))
        )
      })
      await expectMarkerRanges(page, ['flies'])
      await expect.poll(() => activeMarks(page)).toEqual(expected)
    })
  }

  test('collects current split text after initial review loading', async ({
    page,
    context,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await mockBackendFetch(context, { reviewWords: [['robin', 1]] })
    const [worker] = context.serviceWorkers()
    const release = await worker.evaluateHandle(() => {
      let release!: () => void
      const pending = new Promise<void>(resolve => {
        release = resolve
      })
      const fetch = self.fetch.bind(self)
      self.fetch = async (input, init) => {
        const response = await fetch(input, init)
        if (String(input).includes('/api/me/review-words')) await pending
        return response
      }
      return release
    })
    await page.goto(paginatedPath + '?markers')
    const enabling = enableLearningMode(page, extensionId)
    try {
      await expect
        .poll(async () => (await reviewWordsRequests(context)).length)
        .toBe(1)
      await page.locator('#forward').click()
      await expect(page.locator('#tomeshelf-content')).toHaveJSProperty(
        'scrollLeft',
        240
      )
    } finally {
      await release.evaluate(resolve => resolve())
      await release.dispose()
      await enabling
    }
    await expectUnderline(page, 'robin')
    await expectMarkerRanges(page, ['robin'])
  })

  for (const [layout, query] of [
    ['explicit', ''],
    ['flex', '&flex'],
  ]) {
    test(`paints at the restored spread and underlines a first lookup there (${layout})`, async ({
      page,
      extensionId,
      context,
      signedIn: _signedIn,
    }) => {
      const path = paginatedPath + '?restored' + query
      await openPaginated(page, extensionId, '?restored' + query)
      if (query) await expectFlexGeometry(page, true)
      const article = page.locator('#tomeshelf-content')
      const contents = await article.innerHTML()
      await expect(article).toHaveJSProperty('scrollLeft', 480)
      await expect
        .poll(() => registeredWords(page))
        .toEqual(['robin', 'flies', 'crane'])
      await expectUnderline(page, 'flies')
      await page.locator('#forward').click()
      await expect(article).toHaveJSProperty('scrollLeft', 720)
      await expectUnderline(page, 'crane')
      await page.locator('#back').click()

      const panel = await openSidePanel(context, extensionId, path)
      const popover = await clickWord(
        page,
        'heron',
        '#tomeshelf-content p > span:not([data-tomeshelf-page-start])'
      )
      await expect(panel.getByTestId('sidepanel-card-heron')).toBeVisible()
      await expect.poll(() => registeredWords(page)).toContain('heron')
      await popover.getByTestId('word-popover-sentence-translation').click()
      await expect(panel.getByTestId('sidepanel-sentence')).toContainText(
        'The heron flies.'
      )
      await expect(panel.getByTestId('sidepanel-chinese')).toHaveText(
        translation
      )
      await page.bringToFront()
      await expectUnderline(page, 'heron', 2)
      for (let turn = 0; turn < 4; turn++)
        await page.locator('#forward').click()
      await expect(article).toHaveJSProperty('scrollLeft', 1440)
      await expectUnderline(page, 'zebra')
      await expect.poll(() => registeredWords(page)).toEqual(['zebra'])
      expect(await article.innerHTML()).toBe(contents)
      if (query) await expectFlexGeometry(page, true)
    })

    test(`reclips a single spread as the viewport and reader resize (${layout})`, async ({
      page,
      extensionId,
      signedIn: _signedIn,
    }) => {
      await page.setViewportSize({ width: 1100, height: 800 })
      await openPaginated(page, extensionId, '?wide' + query)
      if (query) await expectFlexGeometry(page, false)
      const article = page.locator('#tomeshelf-content')
      await expect(article).toHaveJSProperty('scrollWidth', 1680)
      await expect(article).toHaveJSProperty('clientWidth', 1680)
      await expect.poll(() => registeredWords(page)).toEqual(['fox', 'robin'])
      await expectUnderline(page, 'fox')

      await page.addStyleTag({
        content: '@media (max-width: 1000px) { #clip { width: 120px; } }',
      })
      await page.setViewportSize({ width: 980, height: 800 })
      await expect.poll(() => registeredWords(page)).toEqual(['fox'])
      await page.setViewportSize({ width: 1100, height: 800 })
      await article.evaluate(element => (element.style.width = '240px'))
      await expect.poll(() => registeredWords(page)).toEqual(['fox', 'robin'])
      await page.locator('#forward').click()
      await expect(article).toHaveJSProperty('scrollLeft', 240)
      await expectUnderline(page, 'robin')
    })
  }

  test('turns with highlights off and paints the current document after re-enabling', async ({
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await openPaginated(page, extensionId)
    await expect.poll(() => registeredWords(page)).toEqual(['fox', 'robin'])
    await setHighlightPref(page, extensionId, false)
    await expect.poll(() => registeredWords(page)).toEqual([])
    await page.locator('#forward').click()
    await page.locator('#forward').click()
    await afterNextFrames(page)
    expect(await registeredWords(page)).toEqual([])
    await setHighlightPref(page, extensionId, true)
    await expect
      .poll(() => registeredWords(page))
      .toEqual(['robin', 'flies', 'crane'])
    await page.locator('#replace').click()
    await expect.poll(() => registeredWords(page)).toEqual(['cat'])
  })

  test.describe('endnote anchors', () => {
    test.beforeEach(
      async ({ context, page, extensionId, signedIn: _signedIn }) => {
        await mockBackendFetch(context, {
          wordData: { Id: 'w-stub', LoadCount: 3, Known: false },
          reviewWords: [
            ['fox', 1],
            ['shocks', 1],
            ['migratory', 1],
          ],
        })
        await page.goto(`${FIXTURE_ORIGIN}/tomeshelf.html`, {
          waitUntil: 'domcontentloaded',
        })
        await enableLearningMode(page, extensionId)
        await waitForContentScript(page)
      }
    )

    test('looks up a word inside an anchor without href', async ({ page }) => {
      const popover = await clickWord(page, 'people', '#endnote')
      await expect(
        popover.getByTestId('word-popover-header').locator('h3')
      ).toHaveText('people')
    })

    test('admits visible review words in continuous layout, including an anchor without href', async ({
      page,
    }) => {
      await expect
        .poll(async () =>
          (await getHighlightedWords(page)).map(word => word.text)
        )
        .toContain('shocks')
      await expectUnderline(page, 'shocks')
      expect(await registeredWords(page)).not.toContain('migratory')
      await page.locator('#distant').scrollIntoViewIfNeeded()
      await expect.poll(() => registeredWords(page)).toContain('migratory')
      await expectUnderline(page, 'migratory')
    })

    test('preserves navigation without lookup for an anchor with href', async ({
      page,
    }) => {
      await page.locator('#endnote-link').click()
      await expect(page).toHaveURL(`${FIXTURE_ORIGIN}/tomeshelf.html#endnote`)
      await expect(page.locator('#enx-anchored-overlay')).toHaveCount(0)
    })
  })

  test('click lookup and badge survive an in-page document change', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await mockBackendFetch(context, {
      wordData: { Id: 'w-stub', LoadCount: 3, Known: false },
      reviewWords: [
        ['fox', 1],
        ['zebra', 1],
      ],
    })
    await page.goto(`${FIXTURE_ORIGIN}/tomeshelf.html`, {
      waitUntil: 'domcontentloaded',
    })
    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)

    const popover = await clickWord(page, 'fox', '#tomeshelf-content p')
    await expect(
      popover.getByTestId('word-popover-header').locator('h3')
    ).toHaveText('fox')
    await page.keyboard.press('Escape')

    await page.locator('#next-document').click()
    await expect(page.locator('#tomeshelf-content')).toContainText('zebra')
    await waitForContentScript(page)

    await clickWord(page, 'zebra', '#tomeshelf-content p')
    await expect(
      page.locator(
        '#enx-anchored-overlay [data-testid="word-popover-header"] h3'
      )
    ).toHaveText('zebra')

    await expect
      .poll(() => badgeText(page, extensionId, page.url()), {
        timeout: scaled(5000),
      })
      .toBe('✓')
  })

  // Late meta after the content script starts (ADR-088 Decision 1). The
  // fixture origin is a required host permission, so Playwright cannot grant
  // "Always enable" via chrome.permissions.request (it returns false under
  // automation). Enable while the meta is still absent; when it appears,
  // late recognition cancels and re-enables as tomeshelf. Auto-enable + late
  // meta is covered in content-script tests (tomeshelf.test.ts).
  test('late meta after enable then survives document 2', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await mockBackendFetch(context, {
      wordData: { Id: 'w-stub', LoadCount: 3, Known: false },
      reviewWords: [
        ['fox', 1],
        ['zebra', 1],
      ],
    })

    await page.goto(`${FIXTURE_ORIGIN}/tomeshelf-late.html`, {
      waitUntil: 'domcontentloaded',
    })
    // Learning mode is on and the content script has started (its highlight
    // styles are injected) before any tomeshelf meta exists.
    await enableLearningMode(page, extensionId)
    await waitForContentScript(page, { emptyReviewList: true })
    await expect(page.locator('meta[name="generator"]')).toHaveCount(0)

    // Late insertion, driven by the test rather than a timer.
    await page.evaluate(() => {
      const addMeta = (name: string, content: string) => {
        const meta = document.createElement('meta')
        meta.setAttribute('name', name)
        meta.setAttribute('content', content)
        document.head.appendChild(meta)
      }
      addMeta('generator', 'tomeshelf 1.0.0-e2e')
      addMeta('tomeshelf:book', 'e2e-book-late')
      addMeta('tomeshelf:restores-position', 'true')
      document.body.innerHTML = `
        <article id="tomeshelf-content" data-tomeshelf-block="1">
          <p>
            The quick brown fox jumps over the lazy dog while the patient
            reader keeps reading this first document about foxes and dogs.
          </p>
        </article>
        <button id="next-document" type="button">Next</button>`
      document
        .getElementById('next-document')!
        .addEventListener('click', () => {
          history.pushState({}, '', '/books/x/read/2')
          document.title = 'Tomeshelf fixture — document 2'
          document.getElementById('tomeshelf-content')!.innerHTML =
            '<p data-tomeshelf-block="1">A second document introduces the word zebra found only after the in-page navigation replaces the article content.</p>'
        })
    })
    await expect(page.locator('#tomeshelf-content')).toBeVisible()
    await waitForContentScript(page)

    await clickWord(page, 'fox', '#tomeshelf-content p')
    await page.keyboard.press('Escape')

    await page.locator('#next-document').click()
    await expect(page.locator('#tomeshelf-content')).toContainText('zebra')
    await waitForContentScript(page)

    await clickWord(page, 'zebra', '#tomeshelf-content p')
    await expect
      .poll(() => badgeText(page, extensionId, page.url()), {
        timeout: scaled(5000),
      })
      .toBe('✓')
  })
})
