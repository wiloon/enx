/**
 * @jest-environment-options {"url": "https://x.com/jack/status/20"}
 */
// ADR-144: the X adapter counts Han-only text nodes too -- they never reach
// collectTextNodes, which wants a Latin letter.

import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'

jest.mock('@/config/env')

const LIVE_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'

const tweet = (html: string) =>
  `<article tabindex="-1"><div data-testid="tweetText">${html}</div></article>`

const run = async (): Promise<Record<string, unknown>> => {
  await jest.isolateModulesAsync(async () => {
    const { config } = await import('@/config/env')
    Object.assign(config, { rssxOrigins: [] })
    await import('../content')
  })
  // jscpd:ignore-start (the page URL is x.com, set per file by the docblock, so this file cannot share the other harnesses)
  const calls = (chrome.runtime.onMessage.addListener as jest.Mock).mock.calls
  const listener = calls[calls.length - 1][0] as (
    request: unknown,
    sender: unknown,
    sendResponse: (r: unknown) => void
  ) => unknown
  // jscpd:ignore-end (end of the copied listener lookup)
  return new Promise(resolve => {
    listener({ action: 'enxRun' }, {}, resolve as (r: unknown) => void)
  })
}

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: { type?: string }, callback?: (r: unknown) => void) => {
      if (message.type === 'getReviewWords')
        callback?.({ success: true, reviewWords: [] })
      else callback?.({ success: true })
    }
  )
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  delete (window as { navigation?: unknown }).navigation
})

afterEach(() => {
  ;(chrome.runtime as { id?: string }).id = undefined
  document.dispatchEvent(new Event(STAND_DOWN_EVENT))
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  jest.restoreAllMocks()
})

describe('X tweet language', () => {
  it('stops with not-english when the Han characters sit in a node without Latin letters', async () => {
    document.body.innerHTML = tweet(
      `<span>${'你好'.repeat(6)}</span><span>Hello world</span>`
    )

    expect(await run()).toMatchObject({ success: false, reason: 'not-english' })
  })

  it('proceeds on an English tweet with a few Han characters', async () => {
    document.body.innerHTML = tweet(
      '<span>Hello wonderful world</span><span>你好</span>'
    )

    expect(await run()).toMatchObject({ success: true })
  })
})
