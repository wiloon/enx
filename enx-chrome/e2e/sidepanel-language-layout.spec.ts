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

// 360px leaves the note beside the switch. 320px does not, so the whole note
// wraps under the label and switch.
function notePlacement(width: number): 'inline' | 'wrapped' {
  return width >= 360 ? 'inline' : 'wrapped'
}

async function box(locator: Locator) {
  await expect(locator).toBeVisible()
  const bounds = await locator.boundingBox()
  expect(bounds).not.toBeNull()
  return bounds!
}

function centersAlign(a: { y: number; height: number }, b: { y: number; height: number }) {
  return Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)) <= 1
}

async function expectNoteColors(panel: Page) {
  const colors = await panel.getByText('This page only', { exact: true }).evaluate(scope => {
    const probe = document.createElement('span')
    scope.append(probe)
    probe.style.color = 'var(--color-muted-foreground)'
    const muted = getComputedStyle(probe).color
    probe.style.color = 'var(--color-brand)'
    const brand = getComputedStyle(probe).color
    probe.remove()
    const action = scope.parentElement?.querySelector('button')
    return {
      scope: getComputedStyle(scope).color,
      action: action ? getComputedStyle(action).color : '',
      muted,
      brand,
    }
  })
  expect(colors.scope).toBe(colors.muted)
  expect(colors.action).toBe(colors.brand)
}

async function expectLanguageLayout(
  panel: Page,
  below: Locator,
  placement: 'absent' | 'inline' | 'wrapped' = 'absent',
  textWraps = false
) {
  const label = panel.getByText('Explanations', { exact: true })
  const control = panel.getByRole('group', { name: LANGUAGE_GROUP_NAME })
  const items = [label, control]
  const note = panel.getByTestId('sidepanel-language-note')
  if (placement === 'absent') await expect(note).toHaveCount(0)
  else items.push(note)

  const belowBox = await box(below)
  const clientWidth = await panel.evaluate(
    () => document.documentElement.clientWidth
  )
  const boxes = await Promise.all(items.map(box))
  const [labelBox, controlBox, noteBox] = boxes
  expect(labelBox.x).toBeCloseTo(belowBox.x)
  expect(centersAlign(labelBox, controlBox)).toBe(true)
  if (noteBox) {
    await expectNoteColors(panel)
    const scope = await box(panel.getByText('This page only', { exact: true }))
    const action = await box(panel.getByRole('button', { name: 'Set as default' }))
    if (placement === 'inline') {
      const gap = noteBox.x - (controlBox.x + controlBox.width)
      expect(gap).toBeGreaterThanOrEqual(4)
      expect(gap).toBeLessThanOrEqual(12)
      expect(centersAlign(noteBox, controlBox)).toBe(true)
      expect(centersAlign(scope, action)).toBe(true)
    } else {
      expect(noteBox.x).toBeCloseTo(labelBox.x)
      expect(noteBox.y).toBeGreaterThanOrEqual(
        Math.max(labelBox.y + labelBox.height, controlBox.y + controlBox.height)
      )
      expect(scope.x).toBeGreaterThanOrEqual(noteBox.x)
      expect(action.x + action.width).toBeLessThanOrEqual(noteBox.x + noteBox.width + 1)
      if (textWraps) {
        expect(action.y).toBeGreaterThan(scope.y + scope.height - 1)
      } else {
        expect(centersAlign(scope, action)).toBe(true)
      }
    }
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
      const placement = notePlacement(width)
      await panel.bringToFront()
      await simplifiedChinese.click()
      await expect(simplifiedChinese).toHaveAttribute('aria-pressed', 'true')
      await expect(panel.getByTestId('sidepanel-language-note')).toHaveCount(0)
      const historyBaseline = (await box(history)).y

      await english.click()
      await expect(english).toHaveAttribute('aria-pressed', 'true')
      await expectLanguageLayout(panel, history, placement)
      if (placement === 'inline') {
        expect((await box(history)).y).toBeCloseTo(historyBaseline, 0)
      }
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
      await expectLanguageLayout(panel, hint, placement)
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
      await expectLanguageLayout(panel, history, 'wrapped', true)
      await panel.setViewportSize({ width, height: 640 })
      await expectLanguageLayout(panel, history, placement)
      const noteBeforeSave = await box(panel.getByTestId('sidepanel-language-note'))
      const historyBeforeSave = (await box(history)).y
      await panel.keyboard.press('Enter')
      const status = panel.getByText('Default language updated')
      await expect(status).toBeVisible()
      await expect(status).toHaveAttribute('role', 'status')
      await expect(panel.getByTestId('sidepanel-language-note')).toHaveCount(0)
      const statusBox = await box(status)
      expect(statusBox.x).toBeCloseTo(noteBeforeSave.x, 0)
      expect(statusBox.y).toBeCloseTo(noteBeforeSave.y, 0)
      expect((await box(history)).y).toBeCloseTo(
        placement === 'inline' ? historyBaseline : historyBeforeSave,
        0
      )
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
