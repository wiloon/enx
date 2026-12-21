export type TargetName =
  | 'development'
  | 'homelab'
  | 'homelab-test'
  | 'production'
  | 'test'
  | 'production-cn'
  | 'homelab-cn'

const ALIASES: Record<string, TargetName> = {
  dev: 'development',
  development: 'development',
  lab: 'homelab',
  homelab: 'homelab',
  'homelab-test': 'homelab-test',
  // `staging` was the old name of the homelab target.
  staging: 'homelab',
  prod: 'production',
  production: 'production',
  test: 'test',
  'production-cn': 'production-cn',
  'homelab-cn': 'homelab-cn',
}

/** Maps a Vite mode / VITE_ENV value onto a target, or undefined if unknown. */
export function resolveTargetName(
  value?: string | null
): TargetName | undefined {
  return value ? ALIASES[value.trim().toLowerCase()] : undefined
}
