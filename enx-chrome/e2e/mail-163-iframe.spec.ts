import type { CDPSession, Locator, Page } from '@playwright/test'
import { expect, launchExtensionProfile, test as extensionTest } from './fixtures'
import { mockBackendFetch, translatePosts } from './helpers'

const MAIL = 'https://mail.163.com/js6/main.jsp'
const ORDINARY = 'https://ordinary.example/reading'
const MESSAGE = 'https://mail.163.com/js6/read/readhtml3.jsp'

const test = extensionTest.extend({
  context: async ({ extensionDir, viewport, uiLanguage, seededHostGrant }, use) => {
    expect(seededHostGrant).toBeUndefined()
    const context = await launchExtensionProfile({
      extensionDir, viewport, uiLanguage, headless: true,
      extraArgs: ['--enable-unsafe-extension-debugging'],
    })
    try {
      // The fresh install opens Welcome asynchronously and takes tab focus.
      let welcome: Page | undefined
      await expect.poll(() => {
        welcome = context.pages().find(page => page.url().includes('/welcome?src=install'))
        return Boolean(welcome)
      }).toBe(true)
      await welcome!.close()
      await use(context)
    } finally {
      await context.close()
    }
  },
})

async function evaluateTarget<T>(cdp: CDPSession, targetId: string, expression: string): Promise<T> {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: false })
  try {
    const reply = new Promise<T>((resolve, reject) => {
      const receive = (event: { sessionId: string; message: string }) => {
        if (event.sessionId !== sessionId) return
        const message = JSON.parse(event.message)
        if (message.id !== 1) return
        cdp.off('Target.receivedMessageFromTarget', receive)
        if (message.error || message.result.exceptionDetails) {
          reject(new Error(message.error?.message ?? message.result.exceptionDetails.text))
        } else resolve(message.result.result.value)
      }
      cdp.on('Target.receivedMessageFromTarget', receive)
    })
    await cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({
        id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true },
      }),
    })
    return await reply
  } finally {
    await cdp.send('Target.detachFromTarget', { sessionId })
  }
}

type Control = 'enable' | 'turn-off'

async function toolbar(
  page: Page,
  id: string,
  before: Control,
  after?: Control,
  checkBeforeClick?: () => Promise<void>
) {
  await page.bringToFront()
  const cdp = await page.context().browser()!.newBrowserCDPSession()
  try {
    const pageSession = await page.context().newCDPSession(page)
    const { targetInfo } = await pageSession.send('Target.getTargetInfo')
    await pageSession.detach()
    const { targetInfos } = await cdp.send('Target.getTargets', {
      filter: [{ type: 'tab' }, { exclude: true }],
    })
    const tabs = targetInfos.filter(tab => tab.url === page.url() && tab.browserContextId === targetInfo.browserContextId)
    expect(tabs).toHaveLength(1)
    await cdp.send('Extensions.triggerAction' as Parameters<CDPSession['send']>[0],
      { id, targetId: tabs[0].targetId }).catch(error => {
      throw new Error('The toolbar gate requires Chromium 149+ with Extensions.triggerAction. Set E2E_CHROMIUM_PATH.', { cause: error })
    })
    const popupUrl = `chrome-extension://${id}/popup.html`
    let popup = ''
    await expect.poll(async () => {
      const { targetInfos } = await cdp.send('Target.getTargets')
      popup = targetInfos.find(target => target.url === popupUrl && target.browserContextId === targetInfo.browserContextId)?.targetId ?? ''
      return popup
    }).not.toBe('')
    expect(await evaluateTarget(cdp, popup,
      'chrome.tabs.query({active: true, currentWindow: true}).then(([tab]) => tab?.url)'
    )).toBe(page.url())
    const button = (name: string) => `document.querySelector('[data-testid="learning-mode-${name}"]:enabled')`
    await expect.poll(() => evaluateTarget(cdp, popup, `Boolean(${button(before)})`)).toBe(true)
    await checkBeforeClick?.()
    if (after) {
      await evaluateTarget(cdp, popup, `${button(before)}.click()`)
      await expect.poll(() => evaluateTarget(cdp, popup, `Boolean(${button(after)})`)).toBe(true)
    }
    await cdp.send('Target.closeTarget', { targetId: popup })
  } finally {
    await cdp.detach()
  }
}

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

async function activeTab(page: Page) {
  const worker = page.context().serviceWorkers()[0] ?? await page.context().waitForEvent('serviceworker')
  await page.bringToFront()
  const id = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)
  if (id === undefined) throw new Error('No active fixture tab')
  return { worker, id }
}

async function expectUninstrumented(page: Page, urls: string[]) {
  const { worker, id } = await activeTab(page)
  const { content_scripts, host_permissions } = await worker.evaluate(() => chrome.runtime.getManifest())
  const patterns: string[] = [...(host_permissions ?? []), ...(content_scripts ?? []).flatMap(script => script.matches ?? [])]
  for (const url of urls) {
    for (const pattern of patterns) {
      const glob = pattern.split('*').map(part => part.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')).join('.*')
      expect(pattern === '<all_urls>' || new RegExp(`^${glob}$`).test(url), `${pattern} matches ${url}`).toBe(false)
    }
    const origin = new URL(url).origin
    expect(await worker.evaluate(pattern => chrome.permissions.contains({ origins: [pattern] }), `${origin}/*`)).toBe(false)
  }
  await expect(worker.evaluate(tabId => chrome.tabs.sendMessage(
    tabId, { action: 'getLearningModeStatus' }, { frameId: 0 }
  ), id)).rejects.toThrow('Receiving end does not exist')
}

async function expectBadge(page: Page, badge: string) {
  const { worker, id } = await activeTab(page)
  await expect.poll(() => worker.evaluate(tabId => chrome.action.getBadgeText({ tabId }), id)).toBe(badge)
}

// Construct exact DOM endpoints, then release over the selection to exercise
// the same content-script handler as a mouse selection.
async function select(start: Locator, end: string, from = 0, to?: number) {
  await start.evaluate((element, { end, from, to }) => {
    const first = element.firstChild!
    const last = document.querySelector(end)!.lastChild!
    const lastText = last.nodeType === Node.TEXT_NODE ? last : last.lastChild!
    const selection = window.getSelection()!
    selection.setBaseAndExtent(first, from, lastText, to ?? lastText.textContent!.length)
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  }, { end, from, to })
}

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
  const { worker, id } = await activeTab(page)
  const livePanel = () => worker.evaluate(async tabId => (await chrome.runtime.getContexts({})).find(
    context => context.contextType === 'SIDE_PANEL' &&
      context.documentUrl && new URL(context.documentUrl).searchParams.get('tabId') === String(tabId)
  ) ?? null, id)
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
