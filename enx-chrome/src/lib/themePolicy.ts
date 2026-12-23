import type { TargetName } from '@/config/targetNames'

export const THEME_POLICY_KEY = 'enx-theme-policy-expires-at'
export const THEME_POLICY_INTERVAL = 60_000

export const themePolicyRequired = (target: TargetName) =>
  target === 'production' || target === 'homelab'
