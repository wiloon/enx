// Credential-free configuration for the actual China deployment builds in CI.
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const config = JSON.parse(
  readFileSync(new URL('./cn-build-fixture.json', import.meta.url))
)
for (const [mode, script] of [
  ['production-cn', 'build:prod-cn'],
  ['homelab-cn', 'build:homelab-cn'],
]) {
  const result = spawnSync('pnpm', [script], {
    stdio: 'inherit',
    env: { ...process.env, ...config, VITE_ENV: mode },
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
