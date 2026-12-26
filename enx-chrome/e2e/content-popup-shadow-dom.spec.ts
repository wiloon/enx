// NOTE (ADR-011 issue #11 / #14): highlighting is painted with the CSS Custom
// Highlight API -- there are no `.enx-word` marker elements. A highlighted word
// is a Range in `CSS.highlights`; a lookup is a coordinate click on the word's
// on-screen box (clickHighlightedWord / getHighlightedWordRects in helpers.ts).

import { scaled } from './timeout-scale'
import type { BrowserContext, Page } from '@playwright/test'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  afterNextFrames,
  clickHighlightedWord,
  enableLearningMode,
  fixturePronunciationRecording,
  getHighlightedWords,
  getHighlightedWordsCount,
  isWordHighlighted,
  mockBackendFetch,
  preferencePuts,
  pronunciationPosts,
  stubWikimediaAudio,
  waitForContentScript,
  wordLookupPosts,
} from './helpers'

/** Word top edge from getHighlightedWords centre + height. */
const wordTop = (w: { y: number; height: number }) => w.y - w.height / 2
const wordBottom = (w: { y: number; height: number }) => w.y + w.height / 2

/**
 * The highest highlighted word fully inside the viewport, and a wheel pointer
 * just below it that stays over the page as the word scrolls away.
 */
async function topmostVisibleWord(page: Page) {
  const viewport = page.viewportSize()!
  const words = await getHighlightedWords(page)
  let index = -1
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (wordTop(w) >= 0 && wordBottom(w) <= viewport.height) {
      if (index < 0 || w.y < words[index].y) index = i
    }
  }
  expect(index).toBeGreaterThanOrEqual(0)
  const pointer = {
    x: words[index].x,
    y: Math.min(words[index].y + 40, 400),
  }
  return { index, pointer }
}

/** Wheel until the word's box is fully above the viewport top. */
async function wheelWordAboveViewport(
  page: Page,
  wordIndex: number,
  pointer: { x: number; y: number }
) {
  await page.mouse.move(pointer.x, pointer.y)
  for (let i = 0; i < 50; i++) {
    const words = await getHighlightedWords(page)
    if (wordBottom(words[wordIndex]) < 0) return
    await page.mouse.wheel(0, 180)
  }
  throw new Error(`word ${wordIndex} never left the top of the viewport`)
}

/** Wheel until the word's box is fully below the viewport bottom. */
async function wheelWordBelowViewport(
  page: Page,
  wordIndex: number,
  pointer: { x: number; y: number }
) {
  const viewport = page.viewportSize()!
  await page.mouse.move(pointer.x, pointer.y)
  for (let i = 0; i < 50; i++) {
    const words = await getHighlightedWords(page)
    if (wordTop(words[wordIndex]) > viewport.height) return
    await page.mouse.wheel(0, -180)
  }
  throw new Error(`word ${wordIndex} never left the bottom of the viewport`)
}

/** Wheel until the word's box is fully inside the viewport again. */
async function wheelWordIntoViewport(
  page: Page,
  wordIndex: number,
  pointer: { x: number; y: number }
) {
  const viewport = page.viewportSize()!
  await page.mouse.move(pointer.x, pointer.y)
  for (let i = 0; i < 60; i++) {
    const words = await getHighlightedWords(page)
    const w = words[wordIndex]
    if (wordTop(w) >= 0 && wordBottom(w) <= viewport.height) return
    await page.mouse.wheel(0, wordTop(w) < 0 ? -180 : 180)
  }
  throw new Error(`word ${wordIndex} never returned to the viewport`)
}

async function tagOverlay(page: Page, selector: string, id: string) {
  await page.locator(selector).evaluate((el, tag) => {
    ;(el as HTMLElement).dataset.enxTestId = tag
  }, id)
}

async function overlayHitAtPointer(
  page: Page,
  pointer: { x: number; y: number },
  overlaySelector: string
): Promise<boolean> {
  return page.evaluate(
    ({ x, y, sel }) => {
      const el = document.elementFromPoint(x, y)
      if (!el) return false
      return Boolean(el.closest(sel) || (el.matches?.(sel) ?? false))
    },
    { x: pointer.x, y: pointer.y, sel: overlaySelector }
  )
}

/** Multi-line drag endpoints inside an article paragraph (0-based index). */
async function paragraphLineDragPoints(page: Page, paragraphIndex = 0) {
  return page.evaluate(index => {
    const p = document.querySelectorAll('article p')[index]
    if (!p) throw new Error(`no article paragraph at index ${index}`)
    const range = document.createRange()
    range.selectNodeContents(p)
    const rects = [...range.getClientRects()].filter(r => r.width > 0)
    if (rects.length < 2) {
      throw new Error(`need a multi-line paragraph, got ${rects.length} rects`)
    }
    const first = rects[0]
    const last = rects[rects.length - 1]
    return {
      firstStart: {
        x: first.left + Math.min(12, first.width / 4),
        y: first.top + first.height / 2,
      },
      lastEnd: {
        x: last.right - Math.min(12, last.width / 4),
        y: last.top + last.height / 2,
      },
    }
  }, paragraphIndex)
}

/** Extra scroll room so a word or selection can leave either viewport edge. */
async function addScrollSpacers(page: Page) {
  await page.evaluate(() => {
    if (document.getElementById('enx-e2e-spacer-top')) return
    const top = document.createElement('div')
    top.id = 'enx-e2e-spacer-top'
    top.style.height = '900px'
    document.body.insertBefore(top, document.body.firstChild)
    const bottom = document.createElement('div')
    bottom.id = 'enx-e2e-spacer-bottom'
    bottom.style.height = '900px'
    document.body.appendChild(bottom)
  })
}

async function dragSelect(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number }
) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await page.mouse.up()
}

const STUB_VOICE_NAME = 'E2E US English'

type SpokenUtterance = { text: string; lang: string; voice: string | null }

/**
 * Stub the Web Speech API in the content script's isolated world, where the
 * popover calls it; a page-world init script never reaches that world. The
 * utterance constructor is stubbed too: a real one rejects a fake voice.
 */
async function stubContentScriptSpeech(
  context: BrowserContext,
  page: Page,
  extensionId: string
) {
  const cdp = await context.newCDPSession(page)
  const contextIds: number[] = []
  cdp.on('Runtime.executionContextCreated', ({ context: execution }) => {
    if (execution.origin === `chrome-extension://${extensionId}`) {
      contextIds.push(execution.id)
    }
  })
  await cdp.send('Runtime.enable')
  await expect.poll(() => contextIds.length).toBeGreaterThan(0)

  const evaluate = (expression: string) =>
    Promise.all(
      contextIds.map(async contextId => {
        const { result, exceptionDetails } = await cdp.send(
          'Runtime.evaluate',
          { expression, contextId, returnByValue: true }
        )
        if (exceptionDetails) throw new Error(exceptionDetails.text)
        return result.value
      })
    )

  await evaluate(`(() => {
    const voice = { name: ${JSON.stringify(STUB_VOICE_NAME)}, lang: 'en-US' }
    const synth = window.speechSynthesis
    globalThis.__enxSpoken = []
    globalThis.__enxCancels = 0
    synth.getVoices = () => [{ name: 'E2E German', lang: 'de-DE' }, voice]
    synth.cancel = () => { globalThis.__enxCancels++ }
    synth.speak = utterance => {
      globalThis.__enxSpoken.push({
        text: utterance.text,
        lang: utterance.lang,
        voice: utterance.voice ? utterance.voice.name : null,
      })
    }
    globalThis.SpeechSynthesisUtterance = class {
      constructor(text) { this.text = text; this.lang = ''; this.voice = null }
    }
  })()`)

  return {
    spoken: async (): Promise<SpokenUtterance[]> =>
      (await evaluate('globalThis.__enxSpoken')).flat(),
    cancels: async (): Promise<number> =>
      (await evaluate('globalThis.__enxCancels')).reduce(
        (sum: number, n: number) => sum + n,
        0
      ),
  }
}

// Covers TASK-SPEC-enx-chrome-word-popup-react.md §4.1 (viewport-edge
// anchoring, close paths), §4.2 (style isolation) and §4.4 (resource
// cleanup). Backend calls are stubbed (see mockBackendFetch in helpers.ts)
// so these tests don't depend on enx-api's data -- see TASK-SPEC §4.4
// discussion for why. They still need a real Clerk session (ADR-120): the
// background mints a token before every request, ahead of the stubbed fetch.
// mockBackendFetch answers the review list with FIXTURE_REVIEW_WORDS and
// reflects the clicked word back into the WordData a lookup returns (see
// helpers.ts), so English always matches whatever word was clicked.

test.describe('Word popup - Shadow DOM React implementation', () => {
  // ADR-121: a real Clerk session; skipped (not faked) without credentials.
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test.beforeEach(
    async ({ context, page, extensionId, signedIn: _signedIn }) => {
      await mockBackendFetch(context, {
        wordData: {
          Pronunciation: '[stʌb]',
          Chinese: '存根',
          LoadCount: 3,
          Known: false,
        },
      })
      await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
      await enableLearningMode(page, extensionId)
      // A background tab renders no frames, so each mouse event waits ~1s.
      await page.bringToFront()
      await waitForContentScript(page)
    }
  )

  test('§4.1: popup stays within viewport bounds when anchored near each edge', async ({
    page,
  }) => {
    const words = await getHighlightedWords(page)
    expect(words.length).toBeGreaterThan(0)

    // Pick the document-order index of the word nearest each viewport edge.
    // Indices are stable across the loop (nothing here mutates the highlight
    // set), and clickHighlightedWord only scrolls a word into view when it is
    // *off*-screen -- so these already-visible edge words keep their position
    // and the popup is genuinely anchored near the edge.
    const indexOfExtreme = (
      cmp: (a: number, b: number) => boolean,
      axis: 'x' | 'y'
    ) =>
      words.reduce(
        (best, w, i) => (cmp(w[axis], words[best][axis]) ? i : best),
        0
      )

    const viewport = page.viewportSize()!
    const scenarios: Array<{ label: string; index: number }> = [
      { label: 'top', index: indexOfExtreme((a, b) => a < b, 'y') },
      { label: 'bottom', index: indexOfExtreme((a, b) => a > b, 'y') },
      { label: 'left', index: indexOfExtreme((a, b) => a < b, 'x') },
      { label: 'right', index: indexOfExtreme((a, b) => a > b, 'x') },
    ]

    for (const { label, index } of scenarios) {
      await page.keyboard.press('Escape')
      await expect(page.locator('#enx-anchored-overlay')).toHaveCount(0)

      await clickHighlightedWord(page, index)
      await expect(page.locator('#enx-anchored-overlay')).toBeVisible()

      const popupBox = await page.locator('#enx-anchored-overlay').boundingBox()
      expect(
        popupBox,
        `${label}: popup should render with a bounding box`
      ).toBeTruthy()
      if (!popupBox) continue

      console.log(
        `scenario(${label}) popupBox=`,
        popupBox,
        'viewport=',
        viewport
      )
      expect(popupBox.x, `${label}: left edge >= 0`).toBeGreaterThanOrEqual(0)
      expect(popupBox.y, `${label}: top edge >= 0`).toBeGreaterThanOrEqual(0)
      expect(
        popupBox.x + popupBox.width,
        `${label}: right edge <= viewport width`
      ).toBeLessThanOrEqual(viewport.width)
      expect(
        popupBox.y + popupBox.height,
        `${label}: bottom edge <= viewport height`
      ).toBeLessThanOrEqual(viewport.height)
    }
  })

  for (const theme of ['light', 'dark'] as const) {
    for (const language of ['zh-Hans', 'en'] as const) {
      for (const known of [false, true]) {
        test(`§4.1: dictionary link opens Cambridge (${theme}, ${language}, known=${known})`, async ({
          page,
          context,
        }, testInfo) => {
          await mockBackendFetch(context, {
            explanationLanguage: language,
            wordData: { Id: 'w-cambridge', Known: known },
          })
          const clickedWord = await clickHighlightedWord(page, 0)
          const popup = page.locator('#enx-anchored-overlay')
          await expect(popup).toBeVisible()

          const link = popup.getByRole('link', {
            name: 'Open in Cambridge Dictionary',
          })
          await expect(link).toHaveText('')
          await expect(link.locator('svg')).toHaveAttribute('fill', 'none')
          await expect(link.locator('svg')).toHaveAttribute(
            'stroke',
            'currentColor'
          )
          await expect(link).toHaveAttribute(
            'href',
            `https://dictionary.cambridge.org/search/direct/?datasetsearch=${language === 'en' ? 'english' : 'english-chinese-simplified'}&q=${encodeURIComponent(clickedWord)}`
          )
          const knownButton = popup.getByTestId('word-popover-mark-known')
          if (known) {
            await expect(
              popup.getByText('✓ Known', { exact: true })
            ).toBeVisible()
            await expect(knownButton).toHaveCount(0)
          } else {
            await expect(knownButton).toBeVisible()
          }
          await expect(
            popup.getByRole('button', {
              name: 'Translate sentence in side panel',
            })
          ).toBeVisible()
          await popup.evaluate((host, dark) => {
            host
              .shadowRoot!.querySelector('div')!
              .classList.toggle('dark', dark)
          }, theme === 'dark')
          const row = link.locator('../..')
          const screenshot = await row.screenshot({
            path: testInfo.outputPath(
              `cambridge-${theme}-${language}-${known ? 'known' : 'learning'}.png`
            ),
          })
          await testInfo.attach(
            `cambridge-${theme}-${language}-${known ? 'known' : 'learning'}`,
            { body: screenshot, contentType: 'image/png' }
          )
          await page.keyboard.press('Tab')
          await link.focus()
          await expect(link).toHaveCSS('outline-style', 'solid')
          await expect(link).toHaveCSS('outline-width', '2px')
          await link.hover()
          const hoverColor = await link.evaluate(
            el => getComputedStyle(el).color
          )
          await page.mouse.down()
          const pressedColor = await link.evaluate(
            el => getComputedStyle(el).color
          )
          await page.mouse.up()
          expect(pressedColor).not.toBe(hoverColor)
        })
      }
    }
  }

  test('§4.1: speaker speaks the word on a popup opened from a selection', async ({
    context,
    page,
    extensionId,
  }) => {
    // A double-click leaves the word selected. The speaker's mouseup used to
    // reach handleTextSelection with that selection still live, so it re-ran
    // the lookup and swapped the overlay before the click landed: the query
    // count went up and nothing played.
    const speech = await stubContentScriptSpeech(context, page, extensionId)
    const mediaRequests: string[] = []
    page.on('request', request => {
      if (request.resourceType() === 'media') mediaRequests.push(request.url())
    })

    const [word] = await getHighlightedWords(page)
    await page.mouse.dblclick(word.x, word.y)
    const popup = page.locator('#enx-anchored-overlay')
    const play = popup.locator(
      '[data-testid="word-popover-play-pronunciation"]'
    )
    await expect(play).toBeVisible()
    await popup.evaluate(el => el.setAttribute('data-e2e-marker', 'first'))

    await play.click()

    await expect
      .poll(() => speech.spoken())
      .toEqual([{ text: word.text, lang: 'en-US', voice: STUB_VOICE_NAME }])
    expect(await speech.cancels()).toBeGreaterThan(0)
    expect(mediaRequests).toEqual([])
    // Still the overlay the double-click opened, not a fresh lookup's.
    await expect(popup).toHaveAttribute('data-e2e-marker', 'first')
  })

  for (const tag of ['input', 'textarea'] as const) {
    test(`a double-click in an ${tag} keeps its word selected and looks nothing up`, async ({
      context,
      page,
    }) => {
      // Chrome puts a text field's selection in getSelection().toString(),
      // so the mouseup used to look the word up and the popup took the
      // selection away (enx-ui /lookup's search box).
      await page.evaluate(tag => {
        const field = document.createElement(tag)
        field.id = 'e2e-text-field'
        field.value = 'superseded'
        field.style.cssText = 'font-size:24px;width:300px'
        document.querySelector('article, main, body')!.prepend(field)
      }, tag)
      const field = page.locator('#e2e-text-field')
      const box = (await field.boundingBox())!

      await page.mouse.dblclick(box.x + 40, box.y + box.height / 2)
      // eslint-disable-next-line no-restricted-syntax -- Fixed wait: asserts no popover and no lookup; no event marks "won't".
      await page.waitForTimeout(500)

      await expect(page.locator('#enx-anchored-overlay')).toHaveCount(0)
      expect(await wordLookupPosts(context)).toEqual([])
      expect(
        await field.evaluate((el: HTMLInputElement | HTMLTextAreaElement) => [
          el.selectionStart,
          el.selectionEnd,
        ])
      ).toEqual([0, 'superseded'.length])
    })
  }

  // #686: the stub 401s while Clerk is still signed in, so the forced replay
  // carries a freshly minted token: an unverified session, not a sign-out.
  // The popup stays open with the unverified notice, learning mode keeps its
  // highlights, and nothing else lands on the host page. The signed-out
  // popup (#236) is covered by the unit and integration tests.
  test('§4.1: a 401 while Clerk is signed in leaves the popup open, unverified', async ({
    page,
    context,
  }) => {
    await mockBackendFetch(context, { translateUnauthorized: true })
    const highlighted = await getHighlightedWordsCount(page)
    expect(highlighted).toBeGreaterThan(0)

    await clickHighlightedWord(page, 0)
    const popup = page.locator('#enx-anchored-overlay')
    const notice = popup.locator('[data-testid="word-popover-unverified"]')
    await expect(notice).toHaveText(
      "We couldn't verify your sign-in. Try again, or sign in again.RetrySign in"
    )

    // Nothing closes it a moment later: no account change follows.
    for (let i = 0; i < 6; i++) {
      // eslint-disable-next-line no-restricted-syntax -- Fixed wait: asserts the notice stays for 3 s; a duration, not an event.
      await page.waitForTimeout(500)
      await expect(notice).toBeVisible()
    }
    await expect(
      popup.locator('[data-testid="word-popover-signed-out"]')
    ).toHaveCount(0)
    expect(await getHighlightedWordsCount(page)).toBe(highlighted)
    await expect(page.locator('#enx-session-expired')).toHaveCount(0)
  })

  test('§4.1: loading -> success content renders via data-testid hooks', async ({
    page,
  }) => {
    const popup = page.locator('#enx-anchored-overlay')
    const clickedWord = await clickHighlightedWord(page, 0)
    await expect(popup).toBeVisible()

    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toBeVisible()
    await expect(
      popup.locator('[data-testid="word-popover-header"] h3')
    ).toHaveText(clickedWord)
    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toContainText('存根')
  })

  test('§4.1: failure state renders via data-testid hook', async ({
    page,
    context,
  }) => {
    await mockBackendFetch(context, { translateFails: true })
    const popup = page.locator('#enx-anchored-overlay')
    await clickHighlightedWord(page, 0)
    await expect(popup).toBeVisible()
    await expect(
      popup.locator('[data-testid="word-popover-error"]')
    ).toBeVisible()
  })

  test('ADR-129: a long word keeps the language switch and close button clear of it', async ({
    context,
    page,
  }) => {
    await mockBackendFetch(context, { explanationLanguage: 'zh-Hans' })
    const longWord = 'Pneumonoultramicroscopicsilicovolcanoconiosis'
    await page.evaluate(word => {
      const paragraph = document.createElement('p')
      paragraph.id = 'long-word'
      paragraph.textContent = word
      document.body.prepend(paragraph)
    }, longWord)
    await page.locator('#long-word').dblclick({ position: { x: 20, y: 8 } })

    const popup = page.locator('#enx-anchored-overlay')
    const word = popup.getByRole('heading', { name: longWord })
    const languages = popup.getByRole('group', { name: 'Explanation language' })
    const close = popup.getByTestId('word-popover-close')
    await expect(word).toBeVisible()
    await expect(
      languages.getByRole('button', { name: 'Simplified Chinese' })
    ).toHaveAttribute('aria-pressed', 'true')

    const popupBox = (await popup.boundingBox())!
    const wordBox = (await word.boundingBox())!
    const languagesBox = (await languages.boundingBox())!
    const closeBox = (await close.boundingBox())!
    expect(wordBox.x + wordBox.width).toBeLessThanOrEqual(languagesBox.x)
    expect(languagesBox.x + languagesBox.width).toBeLessThanOrEqual(closeBox.x)
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(
      popupBox.x + popupBox.width
    )

    await languages.getByRole('button', { name: 'English' }).click()
    await expect(
      languages.getByRole('button', { name: 'English' })
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(popup).toBeVisible()
    // ADR-129: the switch lasts for the page visit and saves nothing.
    expect(await preferencePuts(context)).toEqual([])
  })

  test('§4.1: close button / ESC / click-outside all close the popup', async ({
    page,
  }) => {
    const popup = page.locator('#enx-anchored-overlay')

    await clickHighlightedWord(page, 0)
    await expect(popup).toBeVisible()
    await popup.locator('[data-testid="word-popover-close"]').click()
    await expect(popup).toHaveCount(0)

    await clickHighlightedWord(page, 0)
    await expect(popup).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)

    await clickHighlightedWord(page, 0)
    await expect(popup).toBeVisible()
    await afterNextFrames(page) // the click-outside listener attaches a task later
    await page.locator('h1').click()
    await expect(popup).toHaveCount(0)
  })

  test('§4.1: Mark Known closes the popup and drops the word from every highlight bucket', async ({
    context,
    page,
  }) => {
    // The button is offered only for a stored word, one with an Id.
    await mockBackendFetch(context, { wordData: { Id: 'w-known' } })
    const countBefore = await getHighlightedWordsCount(page)
    const word = await clickHighlightedWord(page, 0)
    expect(await isWordHighlighted(page, word)).toBe(true)

    const popup = page.locator('#enx-anchored-overlay')
    const markBtn = popup.locator('[data-testid="word-popover-mark-known"]')
    await expect(markBtn).toBeVisible()
    await markBtn.click()
    await expect(popup).toHaveCount(0)

    // ADR-011: a no-longer-reviewable word drops out of every highlight
    // bucket -- its Range disappears from CSS.highlights rather than the old
    // behaviour of the marker element's underline turning white.
    await expect.poll(() => isWordHighlighted(page, word)).toBe(false)
    expect(await getHighlightedWordsCount(page)).toBeLessThan(countBefore)
  })

  test('§4.2: popup Tailwind styles are isolated from a host page with conflicting class names', async ({
    page,
  }) => {
    const probe = page.locator('#host-conflict-probe')
    const beforeDisplay = await probe.evaluate(
      el => getComputedStyle(el).display
    )
    const beforeFontSize = await probe.evaluate(
      el => getComputedStyle(el).fontSize
    )
    // sanity: fixture's own conflicting rules are actually in effect
    expect(beforeDisplay).toBe('block')
    expect(beforeFontSize).toBe('40px')

    await clickHighlightedWord(page, 0)
    const popup = page.locator('#enx-anchored-overlay')
    await expect(popup).toBeVisible()

    const afterDisplay = await probe.evaluate(
      el => getComputedStyle(el).display
    )
    const afterFontSize = await probe.evaluate(
      el => getComputedStyle(el).fontSize
    )
    expect(afterDisplay, 'host page style unaffected by popup being open').toBe(
      beforeDisplay
    )
    expect(
      afterFontSize,
      'host page style unaffected by popup being open'
    ).toBe(beforeFontSize)

    // reverse: the popup's own Tailwind classes must not be overridden by the
    // host page's conflicting .flex/.text-sm rules
    const headerDisplay = await popup
      .locator('[data-testid="word-popover-header"]')
      .evaluate(el => getComputedStyle(el).display)
    expect(headerDisplay).toBe('flex')
  })

  test('§4.4: 50 open/close cycles leave no residue, bounded heap growth, and clean console', async ({
    page,
    context,
  }) => {
    const consoleIssues: string[] = []
    let unmountLogCount = 0
    page.on('console', msg => {
      if (msg.type() === 'error' || msg.type() === 'warning') {
        consoleIssues.push(`${msg.type()}: ${msg.text()}`)
      }
      if (msg.text().includes('[enx] root unmounted')) {
        unmountLogCount++
      }
    })

    const count = await getHighlightedWordsCount(page)
    expect(count).toBeGreaterThan(0)

    // locator.waitFor(), not waitForSelector(): the latter returns an
    // ElementHandle that pins every closed overlay (and React's ~140 root
    // listeners on it) in the heap, which read as a leak here.
    const openAndClose = async (i: number) => {
      await clickHighlightedWord(page, i % count)
      await page.locator('#enx-anchored-overlay').waitFor()
      await page.evaluate(() => {
        const el = document.getElementById('enx-anchored-overlay') as
          (HTMLElement & { hidePopover: () => void }) | null
        el?.hidePopover()
      })
      // Poll independently of animation frames: on ser8 a background page
      // throttles rAF to ~1 Hz (1,016 ms/cycle); 50 ms polling takes ~63 ms/cycle.
      await page.waitForFunction(
        () => document.querySelectorAll('#enx-anchored-overlay').length === 0,
        undefined,
        { polling: 50 }
      )
    }

    // Warm up before the baseline: the first opens load the popup chunk and
    // initialise React (~1.7 MB, once), which is not growth per cycle.
    const WARMUP = 5
    for (let i = 0; i < WARMUP; i++) await openAndClose(i)

    const cdp = await context.newCDPSession(page)
    await cdp.send('HeapProfiler.enable')
    await cdp.send('HeapProfiler.collectGarbage')
    const heapBefore = await page.evaluate(
      () =>
        (performance as unknown as { memory?: { usedJSHeapSize: number } })
          .memory?.usedJSHeapSize ?? 0
    )

    const CYCLES = 50
    for (let i = WARMUP; i < WARMUP + CYCLES; i++) await openAndClose(i)

    // The toolbar pin hint (ADR-046) is meant to stay up in a fresh profile;
    // only overlays opened by a lookup count as residue.
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll('[popover]:not(.enx-pin-hint)')].map(
          el => el.id || el.className || el.tagName
        )
      ),
      'no residual popover elements after all cycles'
    ).toEqual([])

    await cdp.send('HeapProfiler.collectGarbage')
    const heapAfter = await page.evaluate(
      () =>
        (performance as unknown as { memory?: { usedJSHeapSize: number } })
          .memory?.usedJSHeapSize ?? 0
    )

    console.log(
      'heap before:',
      heapBefore,
      'after:',
      heapAfter,
      'ratio:',
      heapBefore ? heapAfter / heapBefore : 'n/a'
    )
    if (heapBefore > 0) {
      expect(
        heapAfter,
        'heap growth over 50 cycles stays within 1.5x the warmed-up baseline'
      ).toBeLessThanOrEqual(heapBefore * 1.5)
    }

    expect(consoleIssues, consoleIssues.join('\n')).toHaveLength(0)
    expect(unmountLogCount).toBe(WARMUP + CYCLES)
  })
})

// ADR-059 Decision 3: the lookup GET only reads the query count; the click
// adds one with a single POST, and the popover shows the new count without
// waiting for it.
test.describe('Word popup - query count', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('a click shows one more lookup at once and records it with one POST', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await mockBackendFetch(context, {
      wordData: { Id: 'w-stub', LoadCount: 3, Known: false },
    })
    await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await page.bringToFront()
    await waitForContentScript(page)

    const popup = page.locator('#enx-anchored-overlay')
    await clickHighlightedWord(page, 0)
    await expect(popup.getByText('Looked up 4 times')).toBeAttached()

    await expect
      .poll(() => wordLookupPosts(context))
      .toEqual([{ wordId: 'w-stub' }])
  })
})

// #523: when the anchor scrolls out of the viewport, hide the overlay in
// place (visibility:hidden) instead of letting flip/shift park it near the
// pointer. Both the word card and the drag-select hint share the rule.
test.describe('Anchored overlays hide when the reference scrolls off-screen (#523)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  test.describe.configure({ timeout: scaled(90_000) })

  test.beforeEach(
    async ({ context, page, extensionId, signedIn: _signedIn }) => {
      await mockBackendFetch(context, {
        wordData: {
          Pronunciation: '[stʌb]',
          Chinese: '存根',
          LoadCount: 3,
          Known: false,
        },
      })
      await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
      await addScrollSpacers(page)
      await enableLearningMode(page, extensionId)
      // A background tab renders no frames, so each mouse event waits ~1s.
      await page.bringToFront()
      await waitForContentScript(page)
    }
  )

  test('word card: scrolling the word above the top hides it; scrolling back restores it', async ({
    page,
  }) => {
    await page.locator('article').scrollIntoViewIfNeeded()
    const { index, pointer } = await topmostVisibleWord(page)

    await clickHighlightedWord(page, index)
    const popup = page.locator('#enx-anchored-overlay')
    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toBeVisible()
    const wordText = await popup
      .locator('[data-testid="word-popover-header"] h3')
      .innerText()
    await tagOverlay(page, '#enx-anchored-overlay', 'word-card-top')

    await wheelWordAboveViewport(page, index, pointer)

    await expect(popup).toBeHidden()
    await expect(popup).toHaveCount(1)
    await expect(popup).toHaveAttribute('data-enx-test-id', 'word-card-top')
    expect(
      await overlayHitAtPointer(page, pointer, '#enx-anchored-overlay')
    ).toBe(false)
    expect(
      await page.evaluate(
        () => document.querySelectorAll('#enx-anchored-overlay').length
      )
    ).toBe(1)

    await wheelWordIntoViewport(page, index, pointer)

    await expect(popup).toBeVisible()
    await expect(popup).toHaveAttribute('data-enx-test-id', 'word-card-top')
    await expect(
      popup.locator('[data-testid="word-popover-header"] h3')
    ).toHaveText(wordText)
    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toContainText('存根')

    const restored = await getHighlightedWords(page)
    const word = restored[index]
    const box = await popup.boundingBox()
    expect(box).toBeTruthy()
    const wordTopEdge = wordTop(word)
    const wordBottomEdge = wordBottom(word)
    const nearVertically =
      Math.abs(box!.y + box!.height - wordTopEdge) < 48 ||
      Math.abs(box!.y - wordBottomEdge) < 48
    expect(nearVertically, 'popup sits next to the word again').toBe(true)
  })

  test('word card: scrolling the word below the bottom hides it; scrolling back restores it', async ({
    page,
  }) => {
    await page.locator('article').scrollIntoViewIfNeeded()
    // Park a mid-article word near the bottom of the viewport.
    await page.evaluate(() => {
      const article = document.querySelector('article')
      if (!article) return
      const rect = article.getBoundingClientRect()
      window.scrollBy(0, rect.bottom - window.innerHeight + 80)
    })
    await afterNextFrames(page)

    const viewport = page.viewportSize()!
    const words = await getHighlightedWords(page)
    let index = -1
    for (let i = 0; i < words.length; i++) {
      const w = words[i]
      if (wordTop(w) >= 0 && wordBottom(w) <= viewport.height) {
        if (index < 0 || w.y > words[index].y) index = i
      }
    }
    expect(index).toBeGreaterThanOrEqual(0)
    const pointer = {
      x: words[index].x,
      y: Math.max(40, words[index].y - 40),
    }

    await clickHighlightedWord(page, index)
    const popup = page.locator('#enx-anchored-overlay')
    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toBeVisible()
    await tagOverlay(page, '#enx-anchored-overlay', 'word-card-bottom')

    await wheelWordBelowViewport(page, index, pointer)

    await expect(popup).toBeHidden()
    await expect(popup).toHaveAttribute('data-enx-test-id', 'word-card-bottom')
    expect(
      await overlayHitAtPointer(page, pointer, '#enx-anchored-overlay')
    ).toBe(false)

    await wheelWordIntoViewport(page, index, pointer)
    await expect(popup).toBeVisible()
    await expect(popup).toHaveAttribute('data-enx-test-id', 'word-card-bottom')
  })

  test('word card: a lookup that finishes while hidden still shows success on the same overlay', async ({
    page,
    context,
    extensionId,
  }) => {
    await mockBackendFetch(context, {
      wordData: {
        Id: 'w-hide-state',
        Pronunciation: '[stʌb]',
        Chinese: '存根',
        LoadCount: 3,
        Known: false,
      },
      lookupDelayMs: 1200,
      // The quota refuses the prefetch batch, so the click reads the word.
      dailyQuotaLeft: 2,
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await addScrollSpacers(page)
    await enableLearningMode(page, extensionId)
    await page.bringToFront()
    await waitForContentScript(page)
    await page.locator('article').scrollIntoViewIfNeeded()

    const { index, pointer } = await topmostVisibleWord(page)

    await clickHighlightedWord(page, index)
    const popup = page.locator('#enx-anchored-overlay')
    await expect(
      popup.locator('[data-testid="word-popover-loading"]')
    ).toBeVisible()
    await tagOverlay(page, '#enx-anchored-overlay', 'word-card-loading')

    await wheelWordAboveViewport(page, index, pointer)
    await expect(popup).toBeHidden()

    // The delayed lookup lands while the card is still hidden.
    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toBeAttached()
    await expect(popup).toBeHidden()
    await wheelWordIntoViewport(page, index, pointer)

    await expect(popup).toBeVisible()
    await expect(popup).toHaveAttribute('data-enx-test-id', 'word-card-loading')
    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toContainText('存根')
    await expect
      .poll(() => wordLookupPosts(context))
      .toEqual([{ wordId: 'w-hide-state' }])
  })

  test('word card: Escape while hidden closes it for good', async ({
    page,
  }) => {
    await page.locator('article').scrollIntoViewIfNeeded()
    const { index, pointer } = await topmostVisibleWord(page)

    await clickHighlightedWord(page, index)
    const popup = page.locator('#enx-anchored-overlay')
    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toBeVisible()

    await wheelWordAboveViewport(page, index, pointer)
    await expect(popup).toBeHidden()

    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)

    await wheelWordIntoViewport(page, index, pointer)
    await expect(popup).toHaveCount(0)
  })

  test('word card: click-outside while hidden closes it for good', async ({
    page,
  }) => {
    await page.locator('article').scrollIntoViewIfNeeded()
    const { index, pointer } = await topmostVisibleWord(page)

    await clickHighlightedWord(page, index)
    const popup = page.locator('#enx-anchored-overlay')
    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toBeVisible()
    await afterNextFrames(page) // the click-outside listener attaches a task later

    await wheelWordAboveViewport(page, index, pointer)
    await expect(popup).toBeHidden()

    await page.locator('h1').click({ force: true })
    await expect(popup).toHaveCount(0)

    await wheelWordIntoViewport(page, index, pointer)
    await expect(popup).toHaveCount(0)
  })

  test('selection button: forward drag hides when the last line leaves the top', async ({
    page,
    extensionId,
  }) => {
    await page.locator('article').scrollIntoViewIfNeeded()
    const points = await paragraphLineDragPoints(page, 0)
    await dragSelect(page, points.firstStart, points.lastEnd)

    const button = page.locator('.enx-selection-translate-button')
    await expect(button).toBeVisible()
    await tagOverlay(page, '.enx-selection-translate-button', 'sel-forward')

    const anchor = await button.boundingBox()
    expect(anchor).toBeTruthy()
    const pointer = {
      x: points.lastEnd.x,
      y: Math.min((anchor?.y ?? points.lastEnd.y) + 40, 500),
    }

    await page.mouse.move(pointer.x, pointer.y)
    for (let i = 0; i < 30; i++) {
      const stillInView = await page.evaluate(() => {
        const sel = window.getSelection()
        if (!sel || sel.rangeCount === 0) return true
        const rects = sel.getRangeAt(0).getClientRects()
        if (rects.length === 0) return true
        return rects[rects.length - 1].bottom >= 0
      })
      if (!stillInView) break
      await page.mouse.wheel(0, 400)
      if (i === 29) throw new Error('last line never left the top')
    }

    await expect(button).toBeHidden()
    await expect(button).toHaveCount(1)
    await expect(button).toHaveAttribute('data-enx-test-id', 'sel-forward')
    expect(
      await overlayHitAtPointer(
        page,
        pointer,
        '.enx-selection-translate-button'
      )
    ).toBe(false)

    await page.mouse.move(pointer.x, pointer.y)
    for (let i = 0; i < 30; i++) {
      const visible = await button.isVisible().catch(() => false)
      if (visible) break
      await page.mouse.wheel(0, -400)
      if (i === 29) throw new Error('selection button never returned')
    }

    await expect(button).toBeVisible()
    await expect(button).toHaveAttribute('data-enx-test-id', 'sel-forward')

    const lastRect = await page.evaluate(() => {
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0) return null
      const rects = sel.getRangeAt(0).getClientRects()
      if (rects.length === 0) return null
      const last = rects[rects.length - 1]
      return { top: last.top, bottom: last.bottom }
    })
    expect(lastRect).toBeTruthy()
    const box = await button.boundingBox()
    expect(box).toBeTruthy()
    const near =
      Math.abs(box!.y - lastRect!.bottom) < 40 ||
      Math.abs(box!.y + box!.height - lastRect!.top) < 40
    expect(near, 'button sits beside the last line').toBe(true)

    // Click still runs the translate path: the button tears itself down and
    // openSentencePanel writes a pending sentence for this tab.
    await button.click()
    await expect(button).toHaveCount(0)
    const extPage = await page.context().newPage()
    await extPage.goto(`chrome-extension://${extensionId}/popup.html`)
    await expect
      .poll(async () =>
        extPage.evaluate(async () => {
          const all = await chrome.storage.session.get(null)
          return Object.keys(all).some(k =>
            k.startsWith('enx-pending-sentence:')
          )
        })
      )
      .toBe(true)
    await extPage.close()
  })

  test('selection button: backward drag hides when the first line leaves the bottom', async ({
    page,
  }) => {
    // Last paragraph, parked near the bottom of the viewport so wheeling up
    // can push its first line off the bottom edge.
    await page.locator('article p').last().scrollIntoViewIfNeeded()
    await page.evaluate(() => {
      const p = document.querySelector('article p:last-of-type')
      if (!p) return
      const rect = p.getBoundingClientRect()
      window.scrollBy(0, rect.bottom - window.innerHeight + 40)
    })
    await afterNextFrames(page)

    const points = await paragraphLineDragPoints(page, 4)
    await dragSelect(page, points.lastEnd, points.firstStart)

    const button = page.locator('.enx-selection-translate-button')
    await expect(button).toBeVisible()
    await tagOverlay(page, '.enx-selection-translate-button', 'sel-backward')

    const viewport = page.viewportSize()!
    const pointer = {
      x: points.firstStart.x,
      y: Math.max(40, points.firstStart.y - 40),
    }

    await page.mouse.move(pointer.x, pointer.y)
    for (let i = 0; i < 30; i++) {
      const stillInView = await page.evaluate(vh => {
        const sel = window.getSelection()
        if (!sel || sel.rangeCount === 0) return true
        const rects = sel.getRangeAt(0).getClientRects()
        if (rects.length === 0) return true
        return rects[0].top <= vh
      }, viewport.height)
      if (!stillInView) break
      await page.mouse.wheel(0, -400)
      if (i === 29) throw new Error('first line never left the bottom')
    }

    await expect(button).toBeHidden()
    await expect(button).toHaveAttribute('data-enx-test-id', 'sel-backward')
    expect(
      await overlayHitAtPointer(
        page,
        pointer,
        '.enx-selection-translate-button'
      )
    ).toBe(false)

    await page.mouse.move(pointer.x, pointer.y)
    for (let i = 0; i < 30; i++) {
      const visible = await button.isVisible().catch(() => false)
      if (visible) break
      await page.mouse.wheel(0, 400)
      if (i === 29) throw new Error('selection button never returned')
    }

    await expect(button).toBeVisible()
    await expect(button).toHaveAttribute('data-enx-test-id', 'sel-backward')

    const firstRect = await page.evaluate(() => {
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0) return null
      const rects = sel.getRangeAt(0).getClientRects()
      if (rects.length === 0) return null
      return { top: rects[0].top, bottom: rects[0].bottom }
    })
    expect(firstRect).toBeTruthy()
    const box = await button.boundingBox()
    expect(box).toBeTruthy()
    const near =
      Math.abs(box!.y - firstRect!.bottom) < 40 ||
      Math.abs(box!.y + box!.height - firstRect!.top) < 40
    expect(near, 'button sits beside the first line').toBe(true)
  })

  test('selection button: Escape while hidden removes it for good', async ({
    page,
  }) => {
    await page.locator('article').scrollIntoViewIfNeeded()
    const points = await paragraphLineDragPoints(page, 0)
    await dragSelect(page, points.firstStart, points.lastEnd)

    const button = page.locator('.enx-selection-translate-button')
    await expect(button).toBeVisible()

    const pointer = {
      x: points.lastEnd.x,
      y: Math.min(points.lastEnd.y + 40, 500),
    }
    await page.mouse.move(pointer.x, pointer.y)
    for (let i = 0; i < 30; i++) {
      const stillInView = await page.evaluate(() => {
        const sel = window.getSelection()
        if (!sel || sel.rangeCount === 0) return true
        const rects = sel.getRangeAt(0).getClientRects()
        if (rects.length === 0) return true
        return rects[rects.length - 1].bottom >= 0
      })
      if (!stillInView) break
      await page.mouse.wheel(0, 400)
      if (i === 29) throw new Error('last line never left the top')
    }
    await expect(button).toBeHidden()

    await page.keyboard.press('Escape')
    await expect(button).toHaveCount(0)

    await page.mouse.move(pointer.x, pointer.y)
    await page.mouse.wheel(0, -800)
    await page.mouse.wheel(0, -800)
    await expect(button).toHaveCount(0)
  })
})

test.describe('Word popup - pronunciation recordings (ADR-168)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  test.describe.configure({ timeout: scaled(60_000) })

  async function openPopoverForPronunciation(
    context: BrowserContext,
    page: Page,
    extensionId: string,
    url = '/test-page.html'
  ) {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await page.bringToFront()
    await waitForContentScript(page)
    const speech = await stubContentScriptSpeech(context, page, extensionId)
    const clickedWord = await clickHighlightedWord(page, 0)
    const popup = page.locator('#enx-anchored-overlay')
    const speaker = popup.getByTestId('word-popover-play-pronunciation')
    await expect(speaker).toBeVisible()
    return { speech, clickedWord, popup, speaker }
  }

  async function expectSpeechFallback(
    speech: Awaited<ReturnType<typeof stubContentScriptSpeech>>,
    popup: ReturnType<Page['locator']>,
    clickedWord: string
  ) {
    await expect
      .poll(() => speech.spoken(), { timeout: scaled(5000) })
      .toEqual([{ text: clickedWord, lang: 'en-US', voice: STUB_VOICE_NAME }])
    await expect(popup.getByTestId('pronunciation-attribution')).toHaveCount(0)
  }

  test('plays deterministic Wikimedia fixture audio with word-only metadata and attribution', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    const recording = fixturePronunciationRecording()
    await mockBackendFetch(context, { pronunciationRecording: recording })
    const mediaUrls = await stubWikimediaAudio(context)
    const { speech, clickedWord, popup, speaker } =
      await openPopoverForPronunciation(context, page, extensionId)
    await speaker.click()

    const attribution = popup.getByRole('region', {
      name: 'Pronunciation attribution',
    })
    await expect(attribution).toBeVisible()
    await expect(attribution).toContainText('E2E Custom Credit')
    await expect(
      attribution.getByRole('link', { name: 'Wikimedia Commons' })
    ).toHaveAttribute('href', recording.sourceUrl)
    await expect(
      attribution.getByRole('link', { name: 'CC BY 4.0' })
    ).toHaveAttribute('href', recording.licenseUrl)

    expect(mediaUrls).toContain(recording.url)
    expect(await speech.spoken()).toEqual([])
    const posts = await pronunciationPosts(context)
    expect(posts).toHaveLength(1)
    expect(posts[0].url).toContain('/api/pronunciation/recording')
    expect(posts[0].body).toEqual({ word: clickedWord })
  })

  test('falls back to browser speech on delayed media without attribution', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    const delayedUrl =
      'https://upload.wikimedia.org/wikipedia/commons/e2e/delayed.wav'
    await mockBackendFetch(context, {
      pronunciationRecording: fixturePronunciationRecording(delayedUrl),
    })
    let releaseRoute: (() => void) | undefined
    await context.route(delayedUrl, async route => {
      await new Promise<void>(resolve => {
        releaseRoute = resolve
      })
      await route.abort().catch(() => {})
    })

    try {
      const { speech, clickedWord, popup, speaker } =
        await openPopoverForPronunciation(context, page, extensionId)
      await speaker.click()
      await expectSpeechFallback(speech, popup, clickedWord)
    } finally {
      releaseRoute?.()
    }
  })

  test('falls back to browser speech on a real strict-CSP article response', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    const cspAudioUrl =
      'https://upload.wikimedia.org/wikipedia/commons/e2e/csp.wav'
    await mockBackendFetch(context, {
      pronunciationRecording: fixturePronunciationRecording(cspAudioUrl),
    })
    await stubWikimediaAudio(context, cspAudioUrl, 1)
    await page.route('**/strict-csp-article.html', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        headers: {
          'Content-Security-Policy': "default-src 'self'; media-src 'none'",
        },
        body: '<!doctype html><html><body><article><p>Strict software article.</p></article></body></html>',
      })
    })

    const { speech, clickedWord, popup, speaker } =
      await openPopoverForPronunciation(
        context,
        page,
        extensionId,
        '/strict-csp-article.html'
      )
    await speaker.click()
    await expectSpeechFallback(speech, popup, clickedWord)
    const posts = await pronunciationPosts(context)
    expect(posts).toHaveLength(1)
    expect(posts[0].body).toEqual({ word: clickedWord })
  })

  test('coordinates latest-click-wins across popover and Side Panel in both directions while isolating other tabs', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    const recording = fixturePronunciationRecording()
    await mockBackendFetch(context, { pronunciationRecording: recording })
    await stubWikimediaAudio(context, 'https://upload.wikimedia.org/**', 3)

    // Tab A: article with popover
    await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await page.bringToFront()
    await waitForContentScript(page)
    const clickedA = await clickHighlightedWord(page, 0)
    const popupA = page.locator('#enx-anchored-overlay')
    await expect(
      popupA.getByTestId('word-popover-play-pronunciation')
    ).toBeVisible()

    // Tab B: separate article tab with its own popover (distinct URL so
    // enableLearningMode targets Tab B rather than Tab A).
    const pageB = await context.newPage()
    await pageB.goto('/test-page.html?tab=b', {
      waitUntil: 'domcontentloaded',
    })
    await enableLearningMode(pageB, extensionId)
    await pageB.bringToFront()
    await waitForContentScript(pageB)
    await clickHighlightedWord(pageB, 0)
    const popupB = pageB.locator('#enx-anchored-overlay')
    await expect(
      popupB.getByTestId('word-popover-play-pronunciation')
    ).toBeVisible()

    // Find Tab A's Chrome tabId and seed its Side Panel with a card
    const helper = await context.newPage()
    await helper.goto(`chrome-extension://${extensionId}/popup.html`)
    const tabAId = await helper.evaluate(
      async ({ targetUrl, word }) => {
        const tabs = await chrome.tabs.query({})
        const first = tabs.find(t => t.url === targetUrl)
        if (!first?.id) throw new Error('Tab A not found')
        await chrome.storage.session.set({
          [`enx-panel-history:${first.id}`]: {
            entries: [
              {
                kind: 'word',
                word,
                key: word.toLowerCase(),
                dictionaryStatus: 'loaded',
                dictionaryChinese: 'n. 软件',
                contextStatus: 'none',
              },
            ],
            cleared: null,
            nextToken: 0,
            claimedSentenceEventIds: [],
            claimedPageWordEventIds: [],
            clearGeneration: 0,
          },
        })
        return first.id
      },
      { targetUrl: page.url(), word: clickedA }
    )
    await helper.close()

    const panelA = await context.newPage()
    await panelA.goto(
      `chrome-extension://${extensionId}/sidepanel.html?tabId=${tabAId}`
    )
    const panelSpeaker = panelA.getByTestId(
      `sidepanel-play-pronunciation-${clickedA}`
    )
    await expect(panelSpeaker).toBeVisible()

    // Start recordings in Tab A popover and Tab B popover.
    await page.bringToFront()
    const speechA = await stubContentScriptSpeech(context, page, extensionId)
    await popupA.getByTestId('word-popover-play-pronunciation').click()
    await expect(
      popupA.getByTestId('pronunciation-attribution')
    ).toBeVisible()
    const cancelsBeforePanelClick = await speechA.cancels()

    await pageB.bringToFront()
    await popupB.getByTestId('word-popover-play-pronunciation').click()
    await expect(
      popupB.getByTestId('pronunciation-attribution')
    ).toBeVisible()
    // Tab B's click must not cancel Tab A's popover attribution.
    await expect(
      popupA.getByTestId('pronunciation-attribution')
    ).toBeVisible()

    // Direction 1: Tab A Side Panel click cancels Tab A pronunciation, leaves Tab B alone.
    await panelA.bringToFront()
    await panelSpeaker.click()
    await expect(
      panelA.getByTestId('pronunciation-attribution')
    ).toBeVisible()
    await expect
      .poll(() => speechA.cancels())
      .toBeGreaterThan(cancelsBeforePanelClick)
    await expect(
      popupB.getByTestId('pronunciation-attribution')
    ).toBeVisible()

    // Direction 2: reopen Tab A popover (panel pointerdown dismissed it), click
    // its speaker -> cancels Tab A Side Panel attribution, leaves Tab B alone.
    await page.bringToFront()
    await clickHighlightedWord(page, 0)
    await expect(
      panelA.getByTestId('pronunciation-attribution')
    ).toBeVisible()
    await popupA.getByTestId('word-popover-play-pronunciation').click()
    await expect(
      popupA.getByTestId('pronunciation-attribution')
    ).toBeVisible()
    await expect(
      panelA.getByTestId('pronunciation-attribution')
    ).toHaveCount(0)
    await expect(
      popupB.getByTestId('pronunciation-attribution')
    ).toBeVisible()
  })
})
