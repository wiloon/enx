import type { Locator, Page } from '@playwright/test'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  clickWord,
  enableLearningMode,
  mockBackendFetch,
  openSidePanel,
  waitForContentScript,
} from './helpers'
import { setPreference } from './theme-preference'

const PAGE_PATH = '/sentence-pairs.html'
const WORD = 'companies'
const GLOSS = 'Context gloss'
const SENSES = [
  { pos: 'noun', gloss: 'businesses' },
  { pos: 'noun', gloss: 'guests' },
  { pos: 'verb', gloss: 'accompanies' },
  { pos: 'noun', gloss: 'groups', example: 'Several groups arrived.' },
]
const CHINESE = ['n. 公司; 企业', 'n. 客人', 'v. 陪伴', 'n. 团体']

async function checkSenses(card: Locator, texts: string[], selected?: number) {
  const senses = card.getByTestId('sidepanel-sense')
  await expect(senses).toHaveCount(texts.length)
  await expect(card.getByText('this fits', { exact: true })).toHaveCount(0)
  for (const [index, text] of texts.entries()) {
    const sense = senses.nth(index)
    const marked = index === selected
    await expect(sense).toContainText(text)
    const first = sense.locator(':scope > span').first()
    const pos = SENSES.find(item => item.gloss === text)?.pos
    await expect(first).toHaveText(pos ?? text)
    await expect(sense).toHaveAccessibleDescription(
      marked ? 'Matches this context' : ''
    )
    await expect(sense).toHaveCSS('border-left-width', marked ? '2px' : '0px')
    // The thin rule keeps its own padding; there is no inline badge or gap.
    const layout = await sense.evaluate(li => {
      const style = getComputedStyle(li)
      const first = li.firstElementChild!
      const probe = document.createElement('span')
      probe.style.color = 'var(--color-brand)'
      li.append(probe)
      const brand = getComputedStyle(probe).color
      probe.remove()
      return {
        brand,
        border: style.borderLeftColor,
        offset:
          first.getBoundingClientRect().left - li.getBoundingClientRect().left,
        inset:
          parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      }
    })
    if (marked) expect(layout.border).toBe(layout.brand)
    expect(layout.offset).toBeCloseTo(layout.inset)
  }
}

// The combined reply has already passed through the real history store. Use
// that same loaded card as a top-level history fixture to exercise both scopes.
async function moveToTop(panel: Page) {
  await panel.evaluate(async word => {
    const key = `enx-panel-history:${new URL(location.href).searchParams.get('tabId')}`
    const history = (await chrome.storage.session.get(key))[key] as {
      entries: { kind: string; words?: { word: string }[] }[]
    }
    const sentence = history.entries.find(entry => entry.kind === 'sentence')
    const card = sentence?.words?.find(item => item.word === word)
    if (!card) throw new Error('Expected a loaded nested word card')
    await chrome.storage.session.set({
      [key]: { ...history, entries: [{ ...card, kind: 'word' }] },
    })
  }, WORD)
}

test.describe('Side Panel context sense markers (ADR-156)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  for (const language of ['en', 'zh-Hans'] as const) {
    for (const scenario of ['single', 'folded', 'invalid'] as const) {
      test(`${language} ${scenario} pick in both scopes and themes`, async ({
        page,
        context,
        extensionId,
        signedIn: _signedIn,
      }) => {
        const single = scenario === 'single'
        const pick = single ? 1 : scenario === 'folded' ? 4 : 99
        const selected = scenario === 'folded' ? 1 : undefined
        const texts = language === 'en' ? SENSES.map(s => s.gloss) : CHINESE
        const shown = single
          ? [texts[0]]
          : [texts[0], texts[selected === 1 ? 3 : 2]]
        await mockBackendFetch(context, {
          explanationLanguage: language,
          reviewWords: [[WORD, 3]],
          wordData: {
            Id: 'w-companies',
            Chinese: (single ? CHINESE.slice(0, 1) : CHINESE).join('\n'),
            Senses: single ? SENSES.slice(0, 1) : SENSES,
          },
          sentenceReply: {
            words: [
              {
                word: WORD,
                chinese: GLOSS,
                why: 'Context reason',
                sense: pick,
              },
            ],
          },
        })
        await page.goto(PAGE_PATH, { waitUntil: 'domcontentloaded' })
        await enableLearningMode(page, extensionId)
        await waitForContentScript(page)
        const panel = await openSidePanel(context, extensionId, PAGE_PATH)
        const popover = await clickWord(page, WORD, '#pairs')
        await expect(panel.getByTestId(`sidepanel-card-${WORD}`)).toBeVisible()
        await popover.getByTestId('word-popover-sentence-translation').click()
        const card = panel.getByTestId(`sidepanel-card-${WORD}`)
        await expect(
          panel
            .locator('[data-testid^="sidepanel-sentence-entry-"]')
            .getByTestId(`sidepanel-card-${WORD}`)
        ).toBeVisible()
        await expect(card.getByText(GLOSS, { exact: true })).toBeVisible()
        await expect(card.getByText('Context reason')).toBeVisible()
        for (const scope of ['nested', 'top'] as const) {
          if (scope === 'top') {
            await moveToTop(panel)
            await expect(panel.getByTestId('sidepanel-sentence')).toHaveCount(0)
          }
          for (const theme of ['light', 'dark'] as const) {
            await setPreference(context, theme)
            await expect
              .poll(() =>
                panel
                  .locator('html')
                  .evaluate(html => html.classList.contains('dark'))
              )
              .toBe(theme === 'dark')
            await checkSenses(card, shown, selected)
            if (!single) {
              const expand = card.getByRole('button', { name: 'Expand' })
              await expand.click()
              const folded =
                selected === 1 ? [texts[1], texts[2]] : [texts[1], texts[3]]
              await checkSenses(card, [...shown, ...folded], selected)
              await card.getByRole('button', { name: 'Collapse' }).click()
              await checkSenses(card, shown, selected)
            }
          }
        }
      })
    }
  }
})
