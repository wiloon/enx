import { config } from '@/config/env'
import { THEME_POLICY_INTERVAL, THEME_POLICY_KEY, themePolicyRequired } from '@/lib/themePolicy'

let lastAttempt: number | undefined
let expiresAt = 0
let inFlight: Promise<number> | undefined

async function retrievePolicy(): Promise<boolean> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const response = async () => {
      const res = await fetch(`${config.frontendBaseUrl}/theme-policy`, {
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
      })
      return (
        res.status === 200 && (await res.json())?.themeSwitchEnabled === true
      )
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

async function publish(expiry: number): Promise<number> {
  expiresAt = 0
  await chrome.storage.local.set({ [THEME_POLICY_KEY]: expiry })
  expiresAt = expiry
  return expiry
}

export function refreshThemePolicy(): Promise<number> {
  if (!themePolicyRequired(config.environment)) return Promise.resolve(0)
  if (inFlight) return inFlight
  const now = Date.now()
  if (lastAttempt !== undefined && now - lastAttempt < THEME_POLICY_INTERVAL) {
    return Promise.resolve(expiresAt)
  }
  const coldStart = lastAttempt === undefined
  lastAttempt = now
  inFlight = (async () => {
    // An independent worker restart must invalidate any previous lease.
    if (coldStart) await publish(0)
    const enabled = await retrievePolicy()
    return publish(enabled ? now + THEME_POLICY_INTERVAL : 0)
  })().finally(() => {
    inFlight = undefined
  })
  return inFlight
}

export function reconcileThemePolicy(): void {
  void refreshThemePolicy().catch(() => undefined)
}
