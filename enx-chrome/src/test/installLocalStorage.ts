// In-memory chrome.storage.local fixture backed by a plain object, so tests
// can inspect persisted state the way the next service-worker instance reads it.

export function installLocalStorage(
  initial: Record<string, unknown> = {}
): Record<string, unknown> {
  const store: Record<string, unknown> = { ...initial }
  ;(chrome.storage.local.get as jest.Mock)
    .mockClear()
    .mockImplementation(async (key: string) => ({ [key]: store[key] }))
  ;(chrome.storage.local.set as jest.Mock)
    .mockClear()
    .mockImplementation(async (items: Record<string, unknown>) => {
      Object.assign(store, items)
    })
  return store
}
