import type { BrowserContext, Page } from '@playwright/test'

// Respond at the panel's background-message boundary without a Clerk session.
export async function mockPanelMessages(
  target: Page | BrowserContext,
  lookups: string[],
  replies: Record<string, object>,
  englishReplies: Record<string, object> = {}
) {
  await target.addInitScript(
    ({ lookups, replies, englishReplies }) => {
      const sent: string[] = []
      const settled: string[] = []
      const liveReplies = { ...replies }
      ;(globalThis as unknown as { __sent: string[] }).__sent = sent
      ;(globalThis as unknown as { __settled: string[] }).__settled = settled
      ;(globalThis as unknown as { __panelReplies: Record<string, object> }).__panelReplies =
        liveReplies
      const original = chrome.runtime.sendMessage.bind(chrome.runtime) as (
        ...args: unknown[]
      ) => unknown
      chrome.runtime.sendMessage = ((message: unknown, ...rest: unknown[]) => {
        const type = (message as { type?: string })?.type ?? ''
        const callback = rest[rest.length - 1]
        if (!(type in liveReplies) || typeof callback !== 'function')
          return original(message, ...rest)
        if (lookups.includes(type)) sent.push(type)
        // Late enough that the new card is first drawn loading.
        const language = (message as { explanationLanguage?: string }).explanationLanguage
        const reply =
          language === 'en' ? englishReplies[type] ?? liveReplies[type] : liveReplies[type]
        setTimeout(() => {
          callback(reply)
          settled.push(type)
        }, 100)
      }) as typeof chrome.runtime.sendMessage
    },
    { lookups, replies, englishReplies }
  )
}

export const setPanelMessageReply = (panel: Page, type: string, reply: object) =>
  panel.evaluate(
    ([messageType, nextReply]) => {
      ;(
        globalThis as unknown as { __panelReplies: Record<string, object> }
      ).__panelReplies[messageType] = nextReply
    },
    [type, reply] as const
  )

export const sentPanelMessages = (panel: Page) =>
  panel.evaluate(() => (globalThis as unknown as { __sent: string[] }).__sent)

export const settledPanelMessages = (panel: Page) =>
  panel.evaluate(() => (globalThis as unknown as { __settled: string[] }).__settled)
