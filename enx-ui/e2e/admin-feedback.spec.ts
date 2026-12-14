import { type Page } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'
import { expectNoPageOverflow } from './layout'
import { me } from './admin-me'
import type {
  AdminFeedback,
  AdminFeedbackPage,
  ArticleChoiceGroup,
  ArticleChoiceGroupPage,
} from '@/types'

// What jsdom cannot see on the feedback queue (ADR-076): the wide table
// scrolls inside its card instead of widening the page on a phone, and the
// filters stay usable there. Behaviour is covered by the jsdom tests next to
// the page; every /api call here is stubbed.

const LONG_URL =
  'https://www.example-news-site-with-a-long-name.com/2026/11/09/an-article-slug-that-goes-on-and-on-for-layout'

function definitionRecord(
  id: string,
  word: string,
  definition: string
): AdminFeedback {
  return {
    id,
    userId: 'u1',
    kind: 'definition',
    url: 'https://x.com/a/status/2',
    host: 'x.com',
    text: '',
    context: {},
    details: { word, origin: 'ecdict', explanationLanguage: 'en', definition },
    status: 'new',
    createdAt: Date.UTC(2026, 10, 7, 9, 30),
  }
}

const feedback: AdminFeedback[] = [
  {
    id: 'f2',
    userId: 'user_2a9f0c1e7b4d4e6f8a1b2c3d4e5f6a7b',
    kind: 'page_report',
    url: LONG_URL,
    host: 'www.example-news-site-with-a-long-name.com',
    text: '',
    context: { adapter: 'generic', extVersion: '1.12.0' },
    details: { reason: 'no-article-node' },
    status: 'new',
    createdAt: Date.UTC(2026, 10, 9, 12, 0),
  },
  {
    id: 'f1',
    userId: 'u1',
    kind: 'page_report',
    url: 'https://x.com/a/status/1',
    host: 'x.com',
    text: '',
    context: { adapter: 'x', extVersion: '1.12.0' },
    details: { reason: 'no-words' },
    status: 'resolved',
    createdAt: Date.UTC(2026, 10, 8, 9, 30),
  },
  definitionRecord('f3', 'rock', 'n. a stone\nv. to sway'),
  definitionRecord(
    'f4',
    'granite',
    'n. ' +
      'a very hard igneous rock made of crystals of several minerals, '.repeat(
        4
      )
  ),
]

const LONG_SELECTOR =
  'body > div#app-root > main.layout-main > section.content-column > article.story-body[data-component="article-body"]'

const groups: ArticleChoiceGroup[] = [
  {
    host: 'www.example-news-site-with-a-long-name.com',
    selector: LONG_SELECTOR,
    count: 12,
    total: 14,
    sampleUrl: LONG_URL,
  },
  {
    host: 'x.com',
    selector: 'main article',
    count: 3,
    total: 3,
    sampleUrl: 'https://x.com/a/status/1',
  },
]

async function stubApi(page: Page) {
  const json = (body: unknown) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, ...(body as object) }),
  })
  await page.route('**/api/me', (route) => route.fulfill(json(me)))
  await page.route('**/api/version', (route) =>
    route.fulfill(json({ version: 'e2e', commit: '', build_time: '' }))
  )
  const list: Omit<AdminFeedbackPage, 'success'> = {
    feedback,
    nextOffset: null,
  }
  await page.route('**/api/admin/feedback?**', (route) =>
    route.fulfill(json(list))
  )
  const groupList: Omit<ArticleChoiceGroupPage, 'success'> = {
    groups,
    nextOffset: null,
  }
  await page.route('**/api/admin/feedback/article-choices?**', (route) =>
    route.fulfill(json(groupList))
  )
}

// The page itself does not scroll sideways; the table's card does.
async function expectTableScrollsInsideCard(page: Page) {
  await expectNoPageOverflow(page)

  const scroller = page.locator('table').locator('xpath=..')
  const { scrollWidth, clientWidth } = await scroller.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }))
  expect(scrollWidth).toBeGreaterThan(clientWidth)
}

// The definition snapshot keeps its explicit line breaks and wraps a long
// sense inside 24rem (ADR-076 Decision 9). Run at every viewport it is called in.
function definitionSnapshotTests() {
  test('keeps the snapshot line break', async ({ page }) => {
    await page.goto('/admin/feedback')
    const snapshot = page
      .getByTestId('definition-snapshot')
      .filter({ hasText: 'v. to sway' })
    await expect(snapshot).toBeVisible()
    const tops = await snapshot.evaluate((el) => {
      const node = el.firstChild as Text
      const text = node.data
      const split = text.indexOf('\n')
      const topOf = (start: number, end: number) => {
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, end)
        return range.getBoundingClientRect().top
      }
      return [topOf(0, split), topOf(split + 1, text.length)]
    })
    expect(tops[1]).toBeGreaterThan(tops[0])
  })

  test('wraps a long sense inside the column', async ({ page }) => {
    await page.goto('/admin/feedback')
    const snapshot = page
      .getByTestId('definition-snapshot')
      .filter({ hasText: 'igneous rock' })
    await expect(snapshot).toBeVisible()
    const m = await snapshot.evaluate((el) => ({
      width: el.getBoundingClientRect().width,
      height: el.getBoundingClientRect().height,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
    }))
    expect(m.width).toBeLessThanOrEqual(384)
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth)
    expect(m.height).toBeGreaterThan(1.5 * m.lineHeight)
  })
}

test.describe('admin-feedback (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test.beforeEach(async ({ page, signedIn }) => {
    void signedIn
    await stubApi(page)
  })

  definitionSnapshotTests()

  test.describe('on a phone', { tag: '@mobile' }, () => {
    test.use({ viewport: { width: 375, height: 812 } })

    definitionSnapshotTests()

    test('scrolls the table inside its card, not the page', async ({
      page,
    }) => {
      await page.goto('/admin/feedback')
      await expect(page.getByText(LONG_URL)).toBeVisible()

      await expectTableScrollsInsideCard(page)

      await page.screenshot({
        path: 'test-results/admin-feedback-phone.png',
        fullPage: true,
      })
    })

    test('keeps every filter on screen', async ({ page }) => {
      await page.goto('/admin/feedback')
      for (const label of ['View', 'Kind', 'Status']) {
        const box = await page.getByLabel(label).boundingBox()
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(375)
      }
    })

    test('scrolls the article choice groups inside their card, not the page', async ({
      page,
    }) => {
      await page.goto('/admin/feedback')
      await page.getByLabel('View').selectOption('article-choice-groups')
      await expect(page.getByText(LONG_SELECTOR)).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'Resolve all 14' })
      ).toBeAttached()

      await expectTableScrollsInsideCard(page)

      await page.screenshot({
        path: 'test-results/admin-feedback-groups-phone.png',
        fullPage: true,
      })
    })
  })
})
