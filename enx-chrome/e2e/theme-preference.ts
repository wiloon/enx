import type { BrowserContext } from '@playwright/test'

const THEME_KEY = 'enx-theme-preference'

export async function setPreference(
  context: BrowserContext,
  preference: 'light' | 'dark' | 'system'
) {
  await context.serviceWorkers()[0].evaluate(
    async ({ key, preference }) => {
      await chrome.storage.local.set({
        [key]: { preference, updatedAt: Date.now() },
      })
    },
    { key: THEME_KEY, preference }
  )
}
