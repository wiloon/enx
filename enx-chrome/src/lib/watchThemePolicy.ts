import { config } from '@/config/env'
import { sendMessageToBackground } from '@/services/api'
import { THEME_POLICY_INTERVAL, THEME_POLICY_KEY } from './themePolicy'

export const themePolicyRequired = () => config.environment === 'production'

// The worker owns retrieval. Each mounted surface owns its expiry timer, so
// the lease cannot keep dark mode enabled while the worker is suspended.
export function watchThemePolicy(
  apply: (expiresAt: number) => void
): () => void {
  if (!themePolicyRequired()) {
    apply(Infinity)
    return () => undefined
  }
  let expiry = 0
  let generation = 0
  let stopped = false
  let pending = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const update = (value: unknown) => {
    clearTimeout(timer)
    expiry =
      typeof value === 'number' &&
      value > Date.now() &&
      value <= Date.now() + THEME_POLICY_INTERVAL
        ? value
        : 0
    apply(expiry)
    if (expiry)
      timer = setTimeout(() => {
        update(0)
        void refresh()
      }, expiry - Date.now())
  }
  const changed = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ) => {
    if (area !== 'local' || !(THEME_POLICY_KEY in changes)) return
    generation++
    update(changes[THEME_POLICY_KEY].newValue)
  }
  const refresh = async () => {
    if (expiry <= Date.now()) update(0)
    if (pending) return
    pending = true
    const requested = generation
    try {
      const reply = await sendMessageToBackground({
        type: 'refreshThemePolicy',
      })
      if (!stopped && requested === generation) update(reply)
    } catch {
      if (!stopped && requested === generation) update(0)
    } finally {
      pending = false
    }
  }
  const visible = () => {
    if (document.visibilityState === 'visible') void refresh()
  }
  const focus = () => {
    void refresh()
  }
  chrome.storage.onChanged.addListener(changed)
  document.addEventListener('visibilitychange', visible)
  window.addEventListener('focus', focus)
  const interval = setInterval(focus, THEME_POLICY_INTERVAL)
  void refresh()
  return () => {
    stopped = true
    clearInterval(interval)
    clearTimeout(timer)
    chrome.storage.onChanged.removeListener(changed)
    document.removeEventListener('visibilitychange', visible)
    window.removeEventListener('focus', focus)
  }
}
