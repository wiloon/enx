// A returning user: onboarding done and 12 words looked up, so /welcome lands
// on the finished view.
export async function stubReturningUser(page: import('@playwright/test').Page) {
  await page.route('**/api/me/preferences', (route) =>
    route.fulfill({
      json: {
        onboardingCompleted: {
          value: true,
          effective: true,
          editable: false,
        },
      },
    })
  )
  await page.route('**/api/stats/overview**', (route) =>
    route.fulfill({
      json: {
        vocab: { total: 12, mastered: 0 },
        today: { wordsRead: 0, wordLookups: 0 },
        week: { wordsRead: 0 },
        sparkline: [],
      },
    })
  )
}

// The extension answers: installed, and pinned or not.
export async function stubUnpinnedExtension(
  page: import('@playwright/test').Page,
  isOnToolbar = false
) {
  await page.addInitScript((onToolbar) => {
    Object.defineProperty(window, 'chrome', {
      configurable: true,
      value: {
        runtime: {
          sendMessage: (
            _id: string,
            _message: unknown,
            callback: (response: unknown) => void
          ) => callback({ ok: true, isOnToolbar: onToolbar }),
        },
      },
    })
  }, isOnToolbar)
}
