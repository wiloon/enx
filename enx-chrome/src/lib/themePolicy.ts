import type { TargetName } from '@/config/targetNames'

export const THEME_POLICY_KEY = 'enx-theme-policy-expires-at'
export const POPUP_POLICY_KEY = 'enx-popup-policy-expires-at'
export const POLICY_INTERVAL = 60_000

export const themePolicyRequired = (target: TargetName) =>
  target === 'production' || target === 'homelab'
