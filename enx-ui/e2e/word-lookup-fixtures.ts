import type { Page } from '@playwright/test'
import type { WordData } from '@/types'

// Stubs the dictionary lookup and lookup-recording endpoints for one word and
// returns live counters so e2e tests never reach a real API.
export async function stubWordLookupApi(page: Page, word: WordData) {
  const recorded: unknown[] = []
  let lookupCalls = 0
  await page.route('**/api/dictionary/entries{,/query}', (route) => {
    lookupCalls++
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          ...word,
          Word: word.Key,
          Status:
            word.Source === 'timeout'
              ? 'failed'
              : word.Chinese
                ? 'found'
                : 'not_found',
        },
      ]),
    })
  })
  await page.route('**/api/me/word-lookups', (route) => {
    recorded.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ queryCount: word.LoadCount + 1, known: false }),
    })
  })
  return {
    recorded,
    counts: () => ({ lookupCalls, recordCalls: recorded.length }),
  }
}
