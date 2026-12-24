import type { LearningModeShortcut } from '../src/lib/enxExtension'

// Account history with optional unfinished setup and persisted preference writes.
export async function stubReturningUser(
  page: import('@playwright/test').Page,
  completed = true
) {
  let outcome = completed ? 'completed' : 'unset'
  await page.route('**/api/me/preferences', (route) => {
    if (route.request().method() === 'PUT') {
      const changes = route.request().postDataJSON()
      outcome = changes.onboardingOutcome ?? outcome
    }
    const done = outcome !== 'unset'
    return route.fulfill({
      json: {
        onboardingCompleted: {
          value: done,
          effective: done,
          editable: false,
        },
        onboardingOutcome: {
          value: outcome,
          effective: outcome,
          editable: true,
        },
      },
    })
  })
  await page.route('**/api/stats/overview**', (route) =>
    route.fulfill({
      json: {
        vocab: { total: completed ? 12 : 0, mastered: 0 },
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
  isOnToolbar = false,
  requiresSignInForLearningMode?: boolean,
  shortcut?: LearningModeShortcut
) {
  await page.addInitScript(
    ({ isOnToolbar, requiresSignInForLearningMode, shortcut }) => {
      Object.defineProperty(window, 'chrome', {
        configurable: true,
        value: {
          runtime: {
            sendMessage: (
              _id: string,
              _message: unknown,
              callback: (response: unknown) => void
            ) =>
              callback({
                ok: true,
                isOnToolbar,
                requiresSignInForLearningMode,
                shortcut,
              }),
          },
        },
      })
    },
    { isOnToolbar, requiresSignInForLearningMode, shortcut }
  )
}
