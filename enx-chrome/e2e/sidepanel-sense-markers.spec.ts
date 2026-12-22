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
const CHINESE = ['noun 公司; 企业', 'noun 客人', 'verb 陪伴', 'noun 团体']

async function checkSenses(card: Locator, texts: string[], selected?: number) {
  const senses = card.getByTestId('sidepanel-sense')
  await expect(senses).toHaveCount(texts.length)
  await expect(card.getByText('this fits', { exact: true })).toHaveCount(0)
  for (const [index, text] of texts.entries()) {
    const sense = senses.nth(index)
    const marked = index === selected
    await expect(sense).toContainText(text)
    await expect(sense).toHaveAccessibleDescription(
      marked ? 'Matches this context' : ''
    )
    await expect(sense).toHaveCSS('border-left-width', '0px')
    await expect(sense).toHaveCSS('padding-left', '0px')
    const layout = await sense.evaluate((li, matched) => {
      const badge = li.querySelector('[data-testid="definition-pos"]')
      const content = li.firstElementChild!
      const probe = document.createElement('span')
      li.append(probe)
      probe.style.color = 'var(--color-brand)'
      const brand = getComputedStyle(probe).color
      probe.style.color = 'var(--color-muted-foreground)'
      const neutral = getComputedStyle(probe).color
      probe.remove()
      return {
        expected: matched ? brand : neutral,
        actual: getComputedStyle(badge ?? content).color,
        offset:
          content.getBoundingClientRect().left -
          li.getBoundingClientRect().left,
      }
    }, marked)
    if (marked || (await sense.getByTestId('definition-pos').count()))
      expect(layout.actual).toBe(layout.expected)
    expect(layout.offset).toBeCloseTo(0)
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

test.describe('Side Panel context sense markers (ADR-161)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  for (const language of ['en', 'zh-Hans'] as const) {
    for (const scenario of [
      'single',
      'folded',
      'invalid',
      'unlabeled',
    ] as const) {
      test(`${language} ${scenario} pick in both scopes and themes`, async ({
        page,
        context,
        extensionId,
        signedIn: _signedIn,
      }) => {
        const single = scenario === 'single'
        const pick = single
          ? 1
          : scenario === 'folded' || scenario === 'unlabeled'
            ? 4
            : 99
        const selected =
          scenario === 'folded' || scenario === 'unlabeled' ? 1 : undefined
        const english = SENSES.map((sense, index) =>
          scenario === 'unlabeled' && index === 3
            ? { ...sense, pos: '' }
            : sense
        )
        const chinese = CHINESE.map((line, index) =>
          scenario === 'unlabeled' && index === 3 ? '团体' : line
        )
        const texts = language === 'en' ? english.map(s => s.gloss) : chinese
        const shown = single
          ? [texts[0]]
          : [texts[0], texts[selected === 1 ? 3 : 2]]
        await mockBackendFetch(context, {
          explanationLanguage: language,
          reviewWords: [[WORD, 3]],
          wordData: {
            Id: 'w-companies',
            Chinese: (single ? chinese.slice(0, 1) : chinese)
              .map(line =>
                line.replace(/^noun /, 'n. ').replace(/^verb /, 'v. ')
              )
              .join('\n'),
            Senses: single ? english.slice(0, 1) : english,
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
            if (scope === 'nested')
              await expect(card).toHaveCSS('border-left-width', '2px')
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
