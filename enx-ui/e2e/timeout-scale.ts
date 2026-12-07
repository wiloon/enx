// Copied in enx-chrome/e2e/timeout-scale.ts; change both together.
//
// One scale for every e2e timeout (#1578): E2E_TIMEOUT_SCALE=3 on a loaded or
// CPU-throttled host (`task e2e:stress` sets it) triples the per-test,
// expect and webServer timeouts in playwright.config.ts, and every explicit
// timeout a spec passes through scaled(). Unset or invalid means 1.

const parsed = Number(process.env.E2E_TIMEOUT_SCALE)

export const TIMEOUT_SCALE = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1

export const scaled = (ms: number): number => Math.round(ms * TIMEOUT_SCALE)
