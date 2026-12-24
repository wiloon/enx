import { config } from '@/config/env'
import {
  POLICY_INTERVAL,
  POPUP_POLICY_KEY,
  THEME_POLICY_KEY,
  themePolicyRequired,
} from '@/lib/themePolicy'

async function retrievePolicy(url: () => string, field: string): Promise<boolean> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const response = async () => {
      const res = await fetch(url(), {
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
      })
      return res.status === 200 && (await res.json())?.[field] === true
    }
    return await Promise.race([
      response(),
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => {
          controller.abort()
          resolve(false)
        }, 5000)
      }),
    ])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function createPolicy(
  url: () => string,
  field: string,
  key: string,
  resetOnStart = false
) {
  let lastAttempt: number | undefined
  let expiresAt = 0
  let inFlight: Promise<number> | undefined

  async function publish(expiry: number): Promise<number> {
    expiresAt = 0
    await chrome.storage.local.set({ [key]: expiry })
    expiresAt = expiry
    return expiry
  }

  // Popup storage is invalidated as soon as the worker starts, even when
  // nothing has requested a refresh yet.
  const initialReset = resetOnStart ? publish(0).catch(() => 0) : undefined

  return function refresh(): Promise<number> {
    if (inFlight) return inFlight
    const now = Date.now()
    if (lastAttempt !== undefined && now - lastAttempt < POLICY_INTERVAL) {
      return Promise.resolve(expiresAt > now ? expiresAt : 0)
    }
    const coldStart = lastAttempt === undefined
    lastAttempt = now
    inFlight = (async () => {
      if (coldStart) await (initialReset ?? publish(0))
      const enabled = await retrievePolicy(url, field)
      const expiry = now + POLICY_INTERVAL
      return publish(enabled && Date.now() < expiry ? expiry : 0)
    })().finally(() => {
      inFlight = undefined
    })
    return inFlight
  }
}

const refreshTheme = createPolicy(
  () => `${config.frontendBaseUrl}/theme-policy`,
  'themeSwitchEnabled',
  THEME_POLICY_KEY
)
export const refreshPopupPolicy = createPolicy(
  () => new URL('/popup-policy', config.frontendBaseUrl).href,
  'popupStatsEnabled',
  POPUP_POLICY_KEY,
  true
)

export function refreshThemePolicy(): Promise<number> {
  return themePolicyRequired(config.environment)
    ? refreshTheme()
    : Promise.resolve(0)
}

export function reconcileThemePolicy(): void {
  void refreshThemePolicy().catch(() => undefined)
}
