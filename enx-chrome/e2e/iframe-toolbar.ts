import type { CDPSession, Locator, Page } from '@playwright/test'
import { expect, launchExtensionProfile, test as extensionTest } from './fixtures'

export const test = extensionTest.extend({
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

export async function evaluateTarget<T>(cdp: CDPSession, targetId: string, expression: string): Promise<T> {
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

type Control = 'enable' | 'turn-off' | 'choose-article'

export async function toolbar(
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
    const button = (name: Control) => name === 'choose-article'
      ? "document.querySelector('section[aria-label=\"Article area\"] button:enabled')"
      : `document.querySelector('[data-testid="learning-mode-${name}"]:enabled')`
    await expect.poll(() => evaluateTarget(cdp, popup, `Boolean(${button(before)})`)).toBe(true)
    await checkBeforeClick?.()
    if (before === 'choose-article') {
      await evaluateTarget(cdp, popup, `setTimeout(() => ${button(before)}.click(), 0); true`)
      await expect.poll(async () => {
        const { targetInfos } = await cdp.send('Target.getTargets')
        return targetInfos.some(target => target.targetId === popup)
      }).toBe(false)
      return
    }
    if (after) {
      await evaluateTarget(cdp, popup, `${button(before)}.click()`)
      await expect.poll(() => evaluateTarget(cdp, popup, `Boolean(${button(after)})`)).toBe(true)
    }
    await cdp.send('Target.closeTarget', { targetId: popup })
  } finally {
    await cdp.detach()
  }
}

export async function activeTab(page: Page) {
  const worker = page.context().serviceWorkers()[0] ?? await page.context().waitForEvent('serviceworker')
  await page.bringToFront()
  const id = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)
  if (id === undefined) throw new Error('No active fixture tab')
  return { worker, id }
}

export const liveSidePanel = ({ worker, id }: Awaited<ReturnType<typeof activeTab>>) =>
  worker.evaluate(async tabId => (await chrome.runtime.getContexts({})).find(
    context => context.contextType === 'SIDE_PANEL' &&
      context.documentUrl && new URL(context.documentUrl).searchParams.get('tabId') === String(tabId)
  ) ?? null, id)

export async function expectUninstrumented(page: Page, urls: string[]) {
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

export async function expectBadge(page: Page, badge: string) {
  const { worker, id } = await activeTab(page)
  await expect.poll(() => worker.evaluate(tabId => chrome.action.getBadgeText({ tabId }), id)).toBe(badge)
}

// Construct exact DOM endpoints, then release over the selection to exercise
// the same content-script handler as a mouse selection.
export async function select(start: Locator, end: string, from = 0, to?: number) {
  await start.evaluate((element, { end, from, to }) => {
    const first = element.firstChild!
    const last = document.querySelector(end)!.lastChild!
    const lastText = last.nodeType === Node.TEXT_NODE ? last : last.lastChild!
    const selection = window.getSelection()!
    selection.setBaseAndExtent(first, from, lastText, to ?? lastText.textContent!.length)
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  }, { end, from, to })
}
