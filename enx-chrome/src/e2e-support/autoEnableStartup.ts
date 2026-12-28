export const holdAutoEnableStartup = 'e2e-hold-auto-enable-startup'

type StartupEvent = {
  name: string
  at: number
  documentId?: string
}

let recordStartupEvent:
  ((name: string, documentId?: string) => void) | undefined

export function noteAutoEnableStartup(name: string, documentId?: string) {
  recordStartupEvent?.(name, documentId)
}

export function observeAutoEnableStartup() {
  const events: StartupEvent[] = []
  let release!: () => void
  const barrier = new Promise<void>(resolve => {
    release = resolve
  })
  const record = (name: string, documentId?: string) =>
    events.push({
      name,
      documentId,
      at: performance.timeOrigin + performance.now(),
    })

  recordStartupEvent = record
  Object.assign(globalThis, { __enxAutoEnableStartup: { events, release } })
  record('worker-ready')
  return {
    async beforeReconcile() {
      const stored = await chrome.storage.local.get(holdAutoEnableStartup)
      if (stored[holdAutoEnableStartup]) {
        record('held')
        await barrier
      }
      record('reconcile-start')
    },
    record,
  }
}
