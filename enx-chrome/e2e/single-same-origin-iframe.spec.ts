import type { Page } from '@playwright/test'
import { expect } from './fixtures'
import { mockBackendFetch, translatePosts } from './helpers'
import { activeTab, evaluateTarget, expectBadge, expectUninstrumented, liveSidePanel, select, test, toolbar } from './iframe-toolbar'

const TOP = 'https://reader-fixture.example/top'
const CROSS = 'https://other-fixture.example/article'
const CHILD = 'https://reader-fixture.example/article'
const sentence = '<p><span id="word">Fox</span><span id="phrase"> runs fast.</span></p>'
const prose = '<p>The <span id="different">animals</span> in the forest often surprise the hikers who spend their mornings watching the trail.</p>'
const article = '<article>' + sentence + prose + '</article>'
const overlay = '#enx-anchored-overlay'
const popover = overlay + ' [data-testid="word-popover-header"] h3'
const frame = (id: string, url = CHILD, attrs = '') =>
  `<iframe id="${id}" src="${url}" width="440" height="180" ${attrs}></iframe>`
const ignored = frame('hidden', CHILD, 'hidden') + frame('cross', CROSS) +
  frame('excluded', new URL('/excluded', TOP).href) + frame('sandboxed', CHILD, 'sandbox')

async function serve(page: Page, top: string) {
  await page.context().route(url => url.origin === new URL(TOP).origin || url.href === CROSS, route => {
    const url = route.request().url()
    const body = url === TOP ? top : url.endsWith('/excluded')
      ? `<article><p role="button">${'Excluded text. '.repeat(12)}</p></article>${prose}`
      : url.endsWith('/whole') ? sentence.replace('Fox', 'Cat') : article
    return route.fulfill({ contentType: 'text/html', body })
  })
  await page.goto(TOP)
}

for (const outcome of ['top', 'zero', 'multiple'] as const) {
  test(`keeps the top-level result with ${outcome}`, async ({ page, extensionId, context }) => {
    await mockBackendFetch(context)
    await serve(page, ignored + (outcome === 'top' ? article + frame('one') :
      outcome === 'multiple' ? frame('one') + frame('two') : ''))
    await toolbar(page, extensionId, 'enable', outcome === 'top' ? 'turn-off' : 'enable')
    await expectBadge(page, outcome === 'top' ? '✓' : '')
    for (const id of ['hidden', 'cross', 'excluded', 'sandboxed', 'one', 'two']) {
      if (await page.locator('#' + id).count()) {
        await expect(page.frameLocator('#' + id).locator('style[data-enx-highlight-styles]')).toHaveCount(0)
      }
    }
    if (outcome === 'top') {
      await page.locator('#word').click()
      await expect(page.locator(popover)).toHaveText('Fox')
    }
  })
}

test('selects one child and restores it from the picker only while it is still valid', async ({
  signedIn: _signedIn, page, extensionId, context,
}) => {
  await mockBackendFetch(context)
  await serve(page, frame('child') + ignored)
  await expectUninstrumented(page, [TOP, CHILD, CROSS])
  const { worker } = await activeTab(page)
  await worker.evaluate(() => chrome.storage.local.set({ 'enx-article-choice-sharing': false }))
  const child = page.frameLocator('#child')
  await toolbar(page, extensionId, 'enable', 'turn-off')
  await child.locator('#word').click()
  await expect(child.locator(popover)).toHaveText('Fox')
  await expect(page.locator(overlay)).toHaveCount(0)
  for (const hide of [false, true]) {
    await toolbar(page, extensionId, 'choose-article')
    await expect(page.locator('#enx-article-picker')).toBeAttached()
    if (hide) await page.locator('#child').evaluate(el => el.setAttribute('hidden', ''))
    await page.bringToFront()
    await page.locator('body').evaluate(body => {
      body.tabIndex = -1
      body.focus()
    })
    await page.keyboard.press('Escape')
    await expect(page.locator('#enx-article-picker')).toHaveCount(0)
    await expectBadge(page, hide ? '' : '✓')
  }
  await page.locator('#child').evaluate(el => el.removeAttribute('hidden'))
  await child.locator('#word').click()
  await expect(child.locator(overlay)).toHaveCount(0)
  await toolbar(page, extensionId, 'enable', 'turn-off')
  await child.locator('#word').click()
  await expect(child.locator(popover)).toHaveText('Fox')
  await page.locator('#child').evaluate(el => el.setAttribute('src', (el as HTMLIFrameElement).src + '?next'))
  await expect.poll(() => page.frames().some(f => f.url() === CHILD + '?next')).toBe(true)
  await expectBadge(page, '')
  await child.locator('#word').click()
  await expect(child.locator(overlay)).toHaveCount(0)
  await toolbar(page, extensionId, 'enable', 'turn-off')
  await toolbar(page, extensionId, 'turn-off', 'enable')
  await expectBadge(page, '')
  await child.locator('#word').click()
  await expect(child.locator(overlay)).toHaveCount(0)
})

test('uses the live Side Panel and shares the child explanation language', async ({
  signedIn: _signedIn, context, page, extensionId,
}) => {
  await mockBackendFetch(context, { explanationLanguage: 'zh-Hans' })
  await serve(page, frame('child') + frame('whole', new URL('/whole', TOP).href, 'hidden'))
  await toolbar(page, extensionId, 'enable', 'turn-off')
  const child = page.frameLocator('#child')
  const tab = await activeTab(page)
  const cdp = await context.browser()!.newBrowserCDPSession()
  try {
    await child.locator('#word').click()
    await child.getByRole('button', { name: 'English', exact: true }).click()
    await page.keyboard.press('Escape')
    const send = async (surface = child, phrase = false) => {
      await select(surface.locator(phrase ? '#phrase' : '#word'), '#phrase', phrase ? 1 : 0,
        phrase ? ' runs fast'.length : undefined)
      await surface.getByRole('button', { name: 'Translate selection' }).click()
    }
    await send()
    await expect.poll(() => liveSidePanel(tab)).toMatchObject({ documentId: expect.any(String) })
    const panelUrl = (await liveSidePanel(tab))!.documentUrl!
    expect(await tab.worker.evaluate(url => chrome.tabs.query({ url }), panelUrl)).toEqual([])
    const { targetInfos } = await cdp.send('Target.getTargets')
    const target = targetInfos.find(info => info.url === panelUrl)!
    const panel = <T,>(expression: string) => evaluateTarget<T>(cdp, target.targetId, expression)
    const panelText = (selector: string) => panel<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText`)
    const language = (label: string) => `document.querySelector('[aria-label="Explanation language"] button[aria-label="${label}"]')`
    await expect.poll(() => panelText('[data-testid="sidepanel-sentence"]')).toContain('Fox runs fast.')
    await expect.poll(() => panel<string>(`${language('English')}?.getAttribute('aria-pressed')`)).toBe('true')
    await panel(`${language('Simplified Chinese')}.click()`)
    await expect.poll(() => panel<string>(`${language('Simplified Chinese')}?.getAttribute('aria-pressed')`)).toBe('true')
    await page.bringToFront()
    await child.locator('#different').evaluate(el => el.ownerDocument.getSelection()?.removeAllRanges())
    await child.locator('#different').click()
    await expect(child.getByRole('button', { name: 'Simplified Chinese', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await send()
    // Switching back to the saved language omits the one-request override.
    await expect.poll(async () => (await translatePosts(context)).map(post => post.body)).toEqual([
      expect.objectContaining({ sentence: 'Fox runs fast.', explanationLanguage: 'en' }),
      { sentence: 'Fox runs fast.' },
    ])
    await expect.poll(() => panel<boolean>(`
      [...document.querySelectorAll('[data-testid="sidepanel-chinese"]')].some(el => el.innerText.includes('译文'))
    `)).toBe(true)
    await send(child, true)
    await expect.poll(() => panelText('[data-testid="sidepanel-card-runs fast"]')).toContain('语境')
    await expect.poll(async () => (await translatePosts(context)).map(post => post.body)).toEqual(
      expect.arrayContaining([expect.objectContaining({ word: 'runs fast', sentence: 'Fox runs fast.' })])
    )

    await toolbar(page, extensionId, 'turn-off', 'enable')
    await page.locator('#child').evaluate(el => el.remove())
    await page.locator('#whole').evaluate(el => el.removeAttribute('hidden'))
    await toolbar(page, extensionId, 'enable', 'turn-off')
    const whole = page.frameLocator('#whole')
    await whole.locator('#word').evaluate(el => el.onclick = () => el.setAttribute('data-clicked', 'yes'))
    await whole.locator('#word').click()
    await expect(whole.locator('#word')).toHaveAttribute('data-clicked', 'yes')
    await expect(whole.locator(overlay)).toHaveCount(0)
    const count = (await translatePosts(context)).length
    await send(whole)
    await expect.poll(async () => (await translatePosts(context)).length).toBeGreaterThan(count)
  } finally {
    await cdp.detach()
  }
})
