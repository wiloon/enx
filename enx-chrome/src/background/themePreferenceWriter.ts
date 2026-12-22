import { readThemePreference, THEME_PREFERENCE_KEY } from '@/config/preferences'
import { newerTheme, parseThemeRecord } from '@/lib/themeRecord'
import type { ThemeWriteReply } from '@/lib/messageContract'

let pending = Promise.resolve()

export function writeThemePreference(raw: unknown): Promise<ThemeWriteReply> {
  const incoming = parseThemeRecord(raw)
  if (!incoming) return Promise.resolve({ success: false })
  const operation = pending.then(async (): Promise<ThemeWriteReply> => {
    try {
      const current = await readThemePreference()
      const record = newerTheme(current, incoming)
      if (record !== current)
        await chrome.storage.local.set({ [THEME_PREFERENCE_KEY]: record })
      return { success: true, record }
    } catch {
      return { success: false }
    }
  })
  pending = operation.then(() => undefined)
  return operation
}
