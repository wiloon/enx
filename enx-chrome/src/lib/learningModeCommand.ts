// #230: the keyboard shortcut that turns learning mode on or off on the
// current tab without opening the popup. This is the decision; background.ts
// only hands it chrome.commands.onCommand and the chrome.* wrappers.

import type { EnxRunResponse } from '@/lib/enableLearningMode'
import { failed, type EnableFailureReason } from '@/lib/enableOutcome'
import {
  mayTurnOnLearningMode,
  type LearningAccess,
} from '@/lib/learningAccess'
import {
  isLearningModeOn,
  statusForOutcome,
  type LearningModeStatus,
} from '@/lib/learningModeStatus'

/** The manifest's `commands` key; keep the two in step. */
export const TOGGLE_LEARNING_MODE_COMMAND = 'toggle-learning-mode'

/** What the popup shows for the toggle's key. */
export type LearningModeShortcut =
  { bound: true; key: string } | { bound: false }

// Alt+C is only suggested: Chrome leaves the command unbound (an empty
// shortcut) when another extension or Chrome already holds the key, and the
// user can rebind it, so the popup never assumes "Alt+C". `key` is Chrome's
// own string: ⌥C on a Mac, Alt+C elsewhere.
export function learningModeShortcut(
  commands: ReadonlyArray<{ name?: string; shortcut?: string }>
): LearningModeShortcut {
  const key = commands.find(
    command => command.name === TOGGLE_LEARNING_MODE_COMMAND
  )?.shortcut
  return key ? { bound: true, key } : { bound: false }
}

// Where Chrome lets the user bind or change an extension's shortcut. A link
// can't open a chrome:// page from an extension page; chrome.tabs.create can.
const SHORTCUT_SETTINGS_URL = 'chrome://extensions/shortcuts'

export async function openShortcutSettings(tabs: {
  create: (properties: { url: string }) => Promise<unknown>
}): Promise<void> {
  await tabs.create({ url: SHORTCUT_SETTINGS_URL })
}

export interface LearningModeCommandDeps {
  getStatus: (tabId: number) => Promise<LearningModeStatus | undefined>
  learningAccess: () => Promise<LearningAccess>
  enable: (tabId: number) => Promise<EnxRunResponse | undefined>
  disable: (tabId: number) => Promise<void>
  showOnBadge: (tabId: number, status: LearningModeStatus) => Promise<void>
  dispose: () => void
}

/** What the key did; only the tests read it. */
export type LearningModeCommandResult =
  'enabled' | 'disabled' | 'failed' | 'ignored'

export async function runLearningModeCommand(
  command: string,
  tabId: number | undefined,
  observe: (tabId: number) => Promise<LearningModeCommandDeps | undefined>
): Promise<LearningModeCommandResult> {
  if (command !== TOGGLE_LEARNING_MODE_COMMAND || tabId === undefined) {
    return 'ignored'
  }

  const deps = await observe(tabId)
  if (!deps) return 'ignored'
  try {
    // A press while the article is still being prepared does nothing: enxStop
    // can't cancel that run, which would then paint and report ready on a page
    // that believes it is off. A failed run ('error') is off, so the key
    // retries, as the popup's button does.
    const status = await deps.getStatus(tabId)
    if (!status || status.status === 'processing') return 'ignored'
    if (isLearningModeOn(status)) {
      await deps.disable(tabId)
      return 'disabled'
    }

    // Signed out (not anonymous, ADR-095) the popup has no enable button; the
    // badge says why, as on a granted auto-enable site (adr-046 Decision 7).
    if (!mayTurnOnLearningMode(await deps.learningAccess())) {
      await deps.showOnBadge(tabId, { status: 'error', reason: 'signed-out' })
      return 'failed'
    }

    // With the popup closed there is no error line to show, so a failure goes
    // to the badge, as statusForOutcome would put it after any run: `!` for
    // what the user can act on, empty for a page Catglish can't read. For a
    // failure after the article was found, the content script's runWithStatus
    // has already written this same status; writing it again is harmless, and
    // nothing else reports injection-blocked, a throw or unsupported-page.
    let reason: EnableFailureReason
    try {
      const response = await deps.enable(tabId)
      if (!response) return 'ignored'
      if (response.success) return 'enabled'
      reason = response.reason ?? 'error'
    } catch (error) {
      console.warn(`[ENX] shortcut could not enable tab ${tabId}:`, error)
      reason = 'error'
    }
    await deps.showOnBadge(tabId, statusForOutcome(failed(reason)))
    return 'failed'
  } finally {
    deps.dispose()
  }
}
