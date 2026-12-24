import { config } from '@/config/env'
import { sendMessageToBackground } from '@/services/api'
import {
  POLICY_INTERVAL,
  POPUP_POLICY_KEY,
  THEME_POLICY_KEY,
  themePolicyRequired,
} from './themePolicy'
import { sendToBackground } from './messaging'

export function watchThemePolicy(
  apply: (expiresAt: number) => void
): () => void {
  if (!themePolicyRequired(config.environment)) {
    apply(Infinity)
    return () => undefined
  }
  return watchPolicy(
    THEME_POLICY_KEY,
    () => sendMessageToBackground({ type: 'refreshThemePolicy' }),
    apply
  )
}

export function watchPopupPolicy(
  apply: (expiresAt: number) => void
): () => void {
  return watchPolicy(
    POPUP_POLICY_KEY,
    () => sendToBackground({ type: 'refreshPopupPolicy' }),
    apply
  )
}

// Mounted surfaces expire their leases even while the worker is suspended.
function watchPolicy(
  key: string,
  request: () => Promise<number>,
  apply: (expiresAt: number) => void
): () => void {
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
      value <= Date.now() + POLICY_INTERVAL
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
    if (area !== 'local' || !(key in changes)) return
    generation++
    update(changes[key].newValue)
  }
  const refresh = async () => {
    if (expiry <= Date.now()) update(0)
    if (pending) return
    pending = true
    const requested = generation
    try {
      const reply = await request()
      if (!stopped && requested === generation) update(reply)
    } catch {
      if (!stopped && requested === generation && expiry <= Date.now())
        update(0)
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
  const interval = setInterval(focus, POLICY_INTERVAL)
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
