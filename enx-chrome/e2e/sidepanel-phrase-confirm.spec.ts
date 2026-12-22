import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { openSidePanel } from './helpers'
import { setPreference } from './theme-preference'

const PATH = '/sentence-pairs.html'

async function drag(panel: Page, from: number, to: number) {
  // Clear the preceding highlight so Chromium starts a new text selection.
  await panel.mouse.click(2, 2)
  const points = await panel.getByTestId('sidepanel-sentence').evaluate(
    (el, offsets) =>
      offsets.map(offset => {
        const range = document.createRange()
        range.setStart(el.firstChild!, offset)
        range.collapse(true)
        const rect = range.getBoundingClientRect()
        return { x: rect.x, y: rect.y + rect.height / 2 }
      }),
    [from, to]
  )
  await panel.mouse.move(points[0].x, points[0].y)
  await panel.mouse.down()
  await panel.mouse.move(points[1].x, points[1].y, { steps: 12 })
  await panel.mouse.up()
}

for (const theme of ['light', 'dark'] as const) {
  test(`phrase confirmation follows drag endpoint in ${theme}`, async ({
    page,
    context,
    extensionId,
  }) => {
    await setPreference(context, theme)
    await page.goto(PATH)
    const sentence = await page.locator('#pairs').innerText()
    await context.serviceWorkers()[0].evaluate(
      async ({ url, sentence }) => {
        const [tab] = await chrome.tabs.query({ url })
        await chrome.storage.session.set({
          [`enx-panel-history:${tab.id}`]: {
            entries: [
              {
                kind: 'sentence',
                id: 'phrase-fixture',
                sentence,
                clickedWord: '',
                status: 'loaded',
                chinese: '译文',
                words: [],
              },
            ],
            cleared: null,
            nextToken: 0,
            claimedSentenceEventIds: [],
            claimedPageWordEventIds: [],
            clearGeneration: 0,
          },
        })
      },
      { url: page.url(), sentence }
    )
    await context.addInitScript(() => {
      let requests = 0
      Object.defineProperty(window, 'phraseRequests', { get: () => requests })
      const original = chrome.runtime.sendMessage.bind(chrome.runtime)
      chrome.runtime.sendMessage = ((
        message: { type: string },
        callback: (reply: object) => void
      ) => {
        if (message.type === 'translateWordInContext') {
          requests++
          callback({ success: true, chinese: '短语解释' })
        } else return original(message, callback)
      }) as typeof chrome.runtime.sendMessage
    })
    const panel = await openSidePanel(context, extensionId, PATH, {
      width: 650,
      height: 400,
    })
    const button = panel.getByTestId('sidepanel-phrase-confirm')
    const requests = () =>
      panel.evaluate(() => Reflect.get(window, 'phraseRequests'))
    await expect(panel.getByTestId('sidepanel-sentence')).toHaveText(sentence)
    await expect
      .poll(() =>
        panel.locator('html').evaluate(el => el.classList.contains('dark'))
      )
      .toBe(theme === 'dark')

    const measure = () =>
      button.evaluate(el => {
        const selection = window.getSelection()!
        const range = selection.getRangeAt(0)
        const lines = Array.from(range.getClientRects()).filter(
          r => r.width > 0
        )
        const forward = selection.focusOffset === range.endOffset
        const endpoint = forward ? lines.at(-1)! : lines[0]
        const rect = el.getBoundingClientRect()
        const probe = document.createElement('span')
        probe.style.color = 'var(--color-brand)'
        probe.style.backgroundColor = 'var(--color-brand-foreground)'
        document.body.append(probe)
        const brand = getComputedStyle(probe).color
        const foreground = getComputedStyle(probe).backgroundColor
        probe.remove()
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
          gap: Math.max(rect.top - endpoint.bottom, endpoint.top - rect.bottom),
          target: forward ? endpoint.right : endpoint.left,
          lines: lines.length,
          overlap: lines.some(
            line =>
              rect.left < line.right &&
              rect.right > line.left &&
              rect.top < line.bottom &&
              rect.bottom > line.top
          ),
          outline: getComputedStyle(el).outlineStyle,
          brand,
          foreground,
        }
      })

    for (const width of [650, 230]) {
      await panel.setViewportSize({ width, height: 400 })
      for (const reverse of [false, true]) {
        const start = 3
        const end = width === 650 ? 24 : 58
        await drag(panel, reverse ? end : start, reverse ? start : end)
        await expect(button).toBeFocused()
        expect(await requests()).toBe(0)
        const geometry = await measure()
        expect(geometry.width).toBe(32)
        expect(geometry.height).toBe(32)
        expect(geometry.left).toBeGreaterThanOrEqual(0)
        expect(geometry.right).toBeLessThanOrEqual(width)
        expect(geometry.top).toBeGreaterThanOrEqual(0)
        expect(geometry.bottom).toBeLessThanOrEqual(400)
        expect(geometry.overlap).toBe(false)
        expect(geometry.lines > 1).toBe(width === 230)
        expect(geometry.gap).toBeCloseTo(7)
        expect(
          Math.abs(geometry.left + 16 - geometry.target)
        ).toBeLessThanOrEqual(16)
        expect(geometry.outline).toBe('none')
        await expect(button).toHaveCSS(
          'background-color',
          geometry.brand.trim()
        )
        await expect(button).toHaveCSS('color', geometry.foreground)
        await expect(button).toHaveCSS('border-radius', '8px')
        await expect(button.locator('svg')).toHaveCSS('width', '18px')
        await panel.keyboard.press('Tab')
        await panel.keyboard.press('Shift+Tab')
        await expect(button).toBeFocused()
        await expect(button).toHaveCSS('outline-style', 'solid')
        await expect(button).toHaveCSS('outline-color', geometry.brand.trim())
        await panel.keyboard.press('Escape')
        await expect(button).toHaveCount(0)
      }
    }
    // Leave less than a button's height below the selected last line.
    const height = await panel
      .getByTestId('sidepanel-sentence')
      .evaluate(el => {
        const range = document.createRange()
        range.setStart(el.firstChild!, 3)
        range.setEnd(el.firstChild!, 58)
        return Math.ceil(range.getBoundingClientRect().bottom + 10)
      })
    await panel.setViewportSize({ width: 230, height })
    for (const reverse of [false, true]) {
      await drag(panel, reverse ? 58 : 3, reverse ? 3 : 58)
      await expect(button).toBeFocused()
      const geometry = await measure()
      expect(geometry.overlap).toBe(false)
      expect(geometry.top).toBeGreaterThanOrEqual(0)
      expect(geometry.bottom).toBeLessThanOrEqual(height)
      expect(geometry.left).toBeGreaterThanOrEqual(0)
      expect(geometry.right).toBeLessThanOrEqual(230)
      await panel.keyboard.press('Escape')
      await expect(button).toHaveCount(0)
    }
    await panel.setViewportSize({ width: 230, height: 400 })
    await drag(panel, 3, 24)
    await panel.setViewportSize({ width: 240, height: 400 })
    await expect(button).toHaveCount(0)
    expect(await requests()).toBe(0)
    await drag(panel, 3, 24)
    await panel.keyboard.press('Enter')
    await expect(button).toHaveCount(0)
    await expect.poll(requests).toBe(1)
  })
}
