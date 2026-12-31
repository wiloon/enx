import type { Page } from '@playwright/test'
import { expect } from './fixtures'
import { activeTab, evaluateTarget, expectBadge, expectUninstrumented, liveSidePanel, select, test, toolbar } from './iframe-toolbar'
import { mockBackendFetch, translatePosts } from './helpers'

const MAIL = 'https://mail.163.com/js6/main.jsp'
const ORDINARY = 'https://ordinary.example/reading'
const MESSAGE = 'https://mail.163.com/js6/read/readhtml3.jsp'

const frameMarkup = (prefix: string, src = MESSAGE, attributes = '') =>
  `<div class="frame-main-cont-body" id="${prefix}_ScrollDiv" ${attributes}>
    <div id="${prefix}_dvContent"><iframe id="${prefix}_frameBody" name="${prefix}_frameBody" src="${src}" width="440" height="100"></iframe></div>
  </div>`

const SENTENCE = 'Fox runs fast.'
const PHRASE = 'runs fast'
const messageMarkup = `<div>
  Earlier unrelated text belongs to the mailbox
  <div id="content" class="netease_mail_readhtml netease_mail_readhtml_webmail"><span id="body-word">Fox</span><span id="phrase"> runs fast.</span></div>
  <span id="outside">Unrelated mailbox text sits here</span>
</div>`
const overlay = '#enx-anchored-overlay'
const header = `${overlay} [data-testid="word-popover-header"] h3`
const translate = '.enx-selection-translate-button'
const mailboxText = '<article>A <span id="mailbox-word">mailbox</span> contains a long list of messages and folders. This text would become a readable article if learning mode fell back to the mailbox.</article>'

async function serveMail(page: Page, markup: string) {
  await page.context().route(url => url.origin === new URL(MAIL).origin || url.href === ORDINARY, route => {
    const url = new URL(route.request().url())
    const body = url.href === MAIL ? mailboxText + markup :
      url.searchParams.has('next') ? messageMarkup.replace(' netease_mail_readhtml_webmail', '') : messageMarkup
    return route.fulfill({ contentType: 'text/html', body })
  })
  await page.goto(MAIL)
}

test('the toolbar enables only the current mail article', async ({ page, extensionId, context }) => {
  await mockBackendFetch(context)
  await serveMail(page, frameMarkup('current') +
    frameMarkup('hidden', MESSAGE, 'style="display:none"') +
    frameMarkup('unrelated', MESSAGE.replace('readhtml3', 'other')) +
    frameMarkup('crossOrigin', ORDINARY) +
    frameMarkup('zeroSize').replace('width="440" height="100"', 'style="width:0;height:0;border:0"') +
    frameMarkup('wrongName').replace('name="wrongName_frameBody"', 'name="another_frameBody"'))
  await expectUninstrumented(page, [MAIL, MESSAGE])
  const { worker, id } = await activeTab(page)
  const child = page.frameLocator('#current_frameBody')
  await toolbar(page, extensionId, 'enable', 'turn-off', async () => {
    // The toolbar action has granted access. Probe the exact child without
    // installing its listener, then check that it has no receiver yet.
    const frameId = await worker.evaluate(async ({ tabId, name }) => {
      const frames = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: () => window.name,
      })
      return frames.find(frame => frame.result === name)?.frameId
    }, { tabId: id, name: 'current_frameBody' })
    expect(frameId).toBeGreaterThan(0)
    await expect(worker.evaluate(({ tabId, childId }) => chrome.tabs.sendMessage(
      tabId, { action: 'getLearningModeStatus' }, { frameId: childId }
    ), { tabId: id, childId: frameId })).rejects.toThrow('Receiving end does not exist')
  })
  await expectBadge(page, '✓')
  await child.locator('#body-word').click()
  await expect(child.locator(header)).toHaveText('Fox')
  await page.keyboard.press('Escape')
  await expect(child.locator(overlay)).toHaveCount(0)
  await expect(page.locator(overlay)).toHaveCount(0)

  await child.locator('#outside').click()
  await select(child.locator('#outside'), '#outside')
  await expect(child.locator(translate)).toHaveCount(0)
  await select(child.locator('#body-word'), '#outside')
  await expect(child.locator(translate)).toHaveCount(0)
  await expect(child.locator(overlay)).toHaveCount(0)
  for (const name of ['hidden', 'unrelated', 'wrongName', 'zeroSize', 'crossOrigin']) {
    const ignored = page.frameLocator(`#${name}_frameBody`)
    await expect(ignored.locator('#body-word')).toHaveText('Fox')
    await expect(ignored.locator('style[data-enx-highlight-styles]')).toHaveCount(0)
  }
})

for (const count of [0, 2]) {
  test(`the mailbox stays inactive with ${count} eligible children`, async ({ page, extensionId }) => {
    await serveMail(page, count === 0 ? frameMarkup('hidden', MESSAGE, 'hidden') : frameMarkup('one') + frameMarkup('two'))
    await toolbar(page, extensionId, 'enable', 'enable')
    await expectBadge(page, '')
    await page.locator('#mailbox-word').click()
    await expect(page.locator(overlay)).toHaveCount(0)
  })
}

for (const change of ['remove', 'hide', 'navigate'] as const) {
  test(`${change} invalidates the old document until manual re-enable`, async ({ page, extensionId, context }) => {
    await mockBackendFetch(context)
    await serveMail(page, frameMarkup('old'))
    await toolbar(page, extensionId, 'enable', 'turn-off')
    await expectBadge(page, '✓')
    const old = page.frameLocator('#old_frameBody')
    await old.locator('#body-word').click()
    await expect(old.locator(header)).toHaveText('Fox')

    await page.locator('#old_frameBody').evaluate((element, { change, replacement }) => {
      const frame = element as HTMLIFrameElement
      if (change === 'navigate') {
        frame.src += '?next=1'
      } else {
        const container = frame.closest('.frame-main-cont-body')!
        if (change === 'hide') container.setAttribute('hidden', '')
        else container.remove()
        document.body.insertAdjacentHTML('beforeend', replacement)
      }
    }, { change, replacement: frameMarkup('next', MESSAGE + '?next=1') })

    await expect.poll(() => page.frames().some(frame => frame.url() === MESSAGE + '?next=1')).toBe(true)
    const next = change === 'navigate' ? old : page.frameLocator('#next_frameBody')
    await expectBadge(page, '')
    await toolbar(page, extensionId, 'enable')
    await next.locator('#body-word').click()
    await expect(next.locator(overlay)).toHaveCount(0)
    await toolbar(page, extensionId, 'enable', 'turn-off')
    await next.locator('#body-word').click()
    await expect(next.locator(header)).toHaveText('Fox')
    if (change === 'hide') await expect(old.locator(overlay)).toHaveCount(0)

    await toolbar(page, extensionId, 'turn-off', 'enable')
    await expectBadge(page, '')
    await expect(next.locator(overlay)).toHaveCount(0)
    await next.locator('#body-word').click()
    await expect(next.locator(overlay)).toHaveCount(0)
  })
}

test('the ordinary top document still supports lookup and selection', async ({ context, page, extensionId }) => {
  await mockBackendFetch(context)
  await context.route(ORDINARY, route => route.fulfill({
    contentType: 'text/html', body: mailboxText + messageMarkup,
  }))
  await page.goto(ORDINARY)
  await expectUninstrumented(page, [ORDINARY])
  await toolbar(page, extensionId, 'enable', 'turn-off')
  await page.locator('#mailbox-word').click()
  await expect(page.locator(header)).toHaveText('mailbox')
  await page.keyboard.press('Escape')
  await select(page.locator('#outside'), '#outside')
  await expect(page.getByRole('button', { name: 'Translate selection' })).toBeVisible()
  await toolbar(page, extensionId, 'turn-off', 'enable')
  await expect(page.locator(translate)).toHaveCount(0)
})

test('child sentence and phrase gestures open the live tab Side Panel', async ({
  signedIn: _signedIn, context, page, extensionId,
}) => {
  await mockBackendFetch(context, { explanationLanguage: 'zh-Hans' })
  await serveMail(page, frameMarkup('current'))
  await toolbar(page, extensionId, 'enable', 'turn-off')
  const child = page.frameLocator('#current_frameBody')
  const tab = await activeTab(page)
  const { worker, id } = tab
  const livePanel = () => liveSidePanel(tab)
  const cdp = await context.browser()!.newBrowserCDPSession()
  try {
    for (const kind of ['sentence', 'phrase'] as const) {
      expect(await livePanel()).toBeNull()
      if (kind === 'sentence') await select(child.locator('#body-word'), '#phrase')
      else await select(child.locator('#phrase'), '#phrase', 1, 1 + PHRASE.length)
      await child.getByRole('button', { name: 'Translate selection' }).click()
      await expect.poll(livePanel).toMatchObject({ documentId: expect.any(String) })
      const panel = (await livePanel())!
      expect(await worker.evaluate(url => chrome.tabs.query({ url }), panel.documentUrl!)).toEqual([])
      const { targetInfos } = await cdp.send('Target.getTargets')
      const targets = targetInfos.filter(target => target.url === panel.documentUrl)
      expect(targets).toHaveLength(1)
      const selector = kind === 'sentence' ? '[data-testid="sidepanel-sentence"]' :
        `[data-testid="sidepanel-card-${PHRASE}"]`
      const translation = kind === 'sentence' ? '[data-testid="sidepanel-chinese"]' : selector
      await expect.poll(() => evaluateTarget<string[]>(cdp, targets[0].targetId, `
        ${JSON.stringify([selector, translation])}.map(selector => {
          const element = document.querySelector(selector)
          return element?.checkVisibility() ? element.innerText : ''
        })
      `)).toEqual([
        expect.stringContaining(kind === 'sentence' ? SENTENCE : PHRASE),
        expect.stringContaining(kind === 'sentence' ? '译文' : '语境'),
      ])
      await worker.evaluate(tabId => chrome.sidePanel.close({ tabId }), id)
      await expect.poll(livePanel).toBeNull()
    }
    const posts = await translatePosts(context)
    expect(posts.filter(post => post.url.includes('/word-in-context'))).toEqual([
      expect.objectContaining({ body: expect.objectContaining({ word: PHRASE, sentence: SENTENCE }) }),
    ])
  } finally {
    await cdp.detach()
  }
})
