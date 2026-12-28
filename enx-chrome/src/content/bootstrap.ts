// Declarative and exact-document injection share the extension's isolated
// world. Claim it before the content module can install listeners or start
// auto-enable. A new runtime can still take over from an orphan.
const world = globalThis as typeof globalThis & {
  __enxContentBootstrap?: {
    runtime: typeof chrome.runtime
    ready: Promise<unknown>
  }
}
const runtime = chrome.runtime
if (world.__enxContentBootstrap?.runtime !== runtime) {
  world.__enxContentBootstrap = { runtime, ready: import('./content') }
}
export const contentReady = world.__enxContentBootstrap?.ready
