import type { Locator, Page } from '@playwright/test'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import { setPreference } from './theme-preference'
import { expectNoOverlap } from './layout-assertions'
import {
  clickWord,
  enableLearningMode,
  mockBackendFetch,
  openSidePanel,
  preferencePuts,
  translatePosts,
  waitForContentScript,
} from './helpers'

const PAGE_PATH = '/sentence-pairs.html'
const LANGUAGE_GROUP_NAME = 'Explanation language'
const FILLER_COUNT = 16

async function box(locator: Locator) {
  await expect(locator).toBeVisible()
  const bounds = await locator.boundingBox()
  expect(bounds).not.toBeNull()
  return bounds!
}

async function expectLanguageLayout(
  panel: Page,
  below: Locator,
  hasNote = false
) {
  const label = panel.getByText('Explanations', { exact: true })
  const control = panel.getByRole('group', { name: LANGUAGE_GROUP_NAME })
  const items = [label, control]
  const note = panel.getByTestId('sidepanel-language-note')
  if (hasNote) items.push(note)
  else await expect(note).toHaveCount(0)

  const belowBox = await box(below)
  const clientWidth = await panel.evaluate(
    () => document.documentElement.clientWidth
  )
  const boxes = await Promise.all(items.map(box))
  const [labelBox, controlBox, noteBox] = boxes
  expect(labelBox.x).toBeCloseTo(belowBox.x)
  if (hasNote) {
    expect(noteBox.x).toBeCloseTo(labelBox.x)
    expect(noteBox.y).toBeGreaterThanOrEqual(
      Math.max(labelBox.y + labelBox.height, controlBox.y + controlBox.height)
    )
  }
  expectNoOverlap(boxes)
  for (const [index, bounds] of boxes.entries()) {
    expect(bounds.x).toBeGreaterThanOrEqual(belowBox.x)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(clientWidth)
    expect(bounds.y + bounds.height).toBeLessThan(belowBox.y)
    expect(
      await items[index].evaluate(
        element =>
          element.scrollWidth <= element.clientWidth &&
          element.scrollHeight <= element.clientHeight
      )
    ).toBe(true)
  }

  expect(
    await panel.evaluate(() => {
      const root = document.documentElement
      return root.scrollWidth === root.clientWidth
    })
  ).toBe(true)
}

async function translateFromArticle(page: Page) {
  await page.bringToFront()
  const popover = await clickWord(page, 'companies', '#pairs')
  await popover.getByTestId('word-popover-sentence-translation').click()
}

async function seedLongHistory(panel: Page) {
  await panel.evaluate(async count => {
    const tabId = new URL(location.href).searchParams.get('tabId')
    const key = `enx-panel-history:${tabId}`
    const history = (await chrome.storage.session.get(key))[key] as {
      entries: { kind: string }[]
    }
    const sentence = history.entries.find(entry => entry.kind === 'sentence')
    if (!sentence) throw new Error('Expected a sentence card')
    const fillers = Array.from({ length: count }, (_, index) => ({
      ...sentence,
      id: `filler-${index}`,
      sentence: `Sample sentence ${index + 1} from the reading history.`,
      clickedWord: '',
      words: [],
    }))
    await chrome.storage.session.set({
      [key]: { ...history, entries: [...history.entries, ...fillers] },
    })
  }, FILLER_COUNT)
}

test.describe('Side panel explanation language layout', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  for (const { width, key, theme } of [
    { width: 360, key: 'Enter', theme: 'light' },
    { width: 320, key: 'Space', theme: 'dark' },
  ]) {
    test(`labels the language above history and the empty hint at ${width}px`, async ({
      page,
      context,
      extensionId,
      signedIn: _signedIn,
    }) => {
      await setPreference(context, theme as 'light' | 'dark')
      await mockBackendFetch(context, {
        wordData: { Id: 'w-stub', LoadCount: 3, Known: false },
        reviewWords: [['companies', 3]],
        explanationLanguage: 'zh-Hans',
      })
      await page.goto(PAGE_PATH, { waitUntil: 'domcontentloaded' })
      await enableLearningMode(page, extensionId)
      await waitForContentScript(page)
      const panel = await openSidePanel(context, extensionId, PAGE_PATH, {
        width,
        height: 640,
      })
      await expect.poll(() => panel.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(theme === 'dark')
      const hint = panel.getByTestId('sidepanel-empty-state')
      await expectLanguageLayout(panel, hint)

      await translateFromArticle(page)
      const chinese = panel
        .getByTestId('sidepanel-chinese')
        .filter({ hasText: '译文' })
      await expect(chinese).toHaveText('译文')
      const originalId = await chinese.getAttribute('data-translation-id')
      expect(originalId).toMatch(/\tzh-Hans$/)
      const original = panel.getByTestId(
        `sidepanel-sentence-entry-${originalId}`
      )
      const priorText = await original.innerText()
      const beforeSwitch = await translatePosts(context)

      await panel.bringToFront()
      const control = panel.getByRole('group', { name: LANGUAGE_GROUP_NAME })
      const english = control.getByRole('button', {
        name: 'English',
        exact: true,
      })
      const simplifiedChinese = control.getByRole('button', {
        name: 'Simplified Chinese',
      })
      await expect(simplifiedChinese).toHaveAttribute('aria-pressed', 'true')
      await expect(english).toHaveAttribute('aria-pressed', 'false')
      await panel.keyboard.press('Tab')
      await expect(simplifiedChinese).toBeFocused()
      await panel.keyboard.press('Tab')
      await expect(english).toBeFocused()
      await panel.keyboard.press(key)
      await expect(english).toHaveAttribute('aria-pressed', 'true')
      await expect(simplifiedChinese).toHaveAttribute('aria-pressed', 'false')
      expect(await translatePosts(context)).toEqual(beforeSwitch)
      await expect(original).toHaveText(priorText, { useInnerText: true })

      await translateFromArticle(page)
      const englishTranslation = panel
        .getByTestId('sidepanel-chinese')
        .filter({ hasText: 'An English restatement.' })
      await expect(englishTranslation).toHaveText('An English restatement.')
      const requests = await translatePosts(context)
      expect(requests.slice(0, -1)).toEqual(beforeSwitch)
      expect(requests.at(-1)?.body).toMatchObject({ explanationLanguage: 'en' })
      await expect(original.getByTestId('sidepanel-chinese')).toHaveText('译文')
      expect(await preferencePuts(context)).toEqual([])

      await seedLongHistory(panel)
      const cards = panel.getByTestId('sidepanel-sentence')
      await expect(cards).toHaveCount(FILLER_COUNT + 2)
      const history = panel.getByText(`History · ${FILLER_COUNT + 2}`, {
        exact: true,
      })
      await expectLanguageLayout(panel, history, true)
      expect((await box(original)).x).toBeCloseTo((await box(history)).x)

      await panel.bringToFront()
      await panel.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight)
      )
      expect(await panel.evaluate(() => window.scrollY)).toBeGreaterThan(640)
      const clear = panel.getByRole('button', { name: 'Clear', exact: true })
      await expect(clear).toBeInViewport({ ratio: 1 })
      await clear.click()
      const undo = panel.getByRole('button', { name: 'Undo', exact: true })
      await expect(undo).toBeInViewport({ ratio: 1 })
      await expect(cards).toHaveCount(0)
      await expectLanguageLayout(panel, hint, true)
      await undo.click()
      await expect(cards).toHaveCount(FILLER_COUNT + 2)
      await expect(original.getByTestId('sidepanel-chinese')).toHaveText('译文')
      await expect(clear).toBeInViewport({ ratio: 1 })
      await panel.evaluate(() => window.scrollTo(0, 0))
      const save = panel.getByRole('button', { name: 'Set as default' })
      await expect(save).toBeVisible()
      await english.focus()
      await panel.keyboard.press('Tab')
      await expect(save).toBeFocused()
      await panel.setViewportSize({ width: 180, height: 640 })
      await expectLanguageLayout(panel, history, true)
      const noteText = panel.getByText('This page only', { exact: true })
      expect((await box(save)).y).toBeGreaterThan((await box(noteText)).y)
      await panel.setViewportSize({ width, height: 640 })
      await panel.keyboard.press('Enter')
      await expect(panel.getByText('Default language updated')).toBeVisible()
      await expect(panel.getByTestId('sidepanel-language-note')).toHaveCount(0)
      expect(await preferencePuts(context)).toEqual(['en'])
      expect(await translatePosts(context)).toEqual(requests)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await enableLearningMode(page, extensionId)
      await waitForContentScript(page)
      await panel.reload()
      await expect(english).toHaveAttribute('aria-pressed', 'true')
      await expect(panel.getByTestId('sidepanel-language-note')).toHaveCount(0)
    })
  }
})
