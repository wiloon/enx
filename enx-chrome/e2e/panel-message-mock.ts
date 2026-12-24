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
      ;(globalThis as unknown as { __sent: string[] }).__sent = sent
      const original = chrome.runtime.sendMessage.bind(chrome.runtime) as (
        ...args: unknown[]
      ) => unknown
      chrome.runtime.sendMessage = ((message: unknown, ...rest: unknown[]) => {
        const type = (message as { type?: string })?.type ?? ''
        const callback = rest[rest.length - 1]
        if (!(type in replies) || typeof callback !== 'function')
          return original(message, ...rest)
        if (lookups.includes(type)) sent.push(type)
        // Late enough that the new card is first drawn loading.
        const language = (message as { explanationLanguage?: string }).explanationLanguage
        const reply = language === 'en' ? englishReplies[type] ?? replies[type] : replies[type]
        setTimeout(() => callback(reply), 100)
      }) as typeof chrome.runtime.sendMessage
    },
    { lookups, replies, englishReplies }
  )
}

export const sentPanelMessages = (panel: Page) =>
  panel.evaluate(() => (globalThis as unknown as { __sent: string[] }).__sent)
