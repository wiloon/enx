// One-time in-memory handoff from the Home header input to /lookup: Home
// stashes the submitted word before navigating to /lookup?word=…, keeping the
// handoff out of the URL. Word Lookup consumes and drops it before reading the
// dictionary, and any full navigation, reload, Back/Forward, or route change
// away from /lookup leaves no pending handoff behind.

let pendingHandoff: string | null = null

export function lookupHref(word: string): string {
  return `/lookup?word=${encodeURIComponent(word.trim())}`
}

export function stashLookupHandoff(word: string): boolean {
  const trimmed = word.trim()
  if (!trimmed) {
    pendingHandoff = null
    return false
  }
  pendingHandoff = trimmed
  return true
}

export function clearLookupHandoff(): void {
  pendingHandoff = null
}

export function consumeLookupHandoff(word: string): boolean {
  const trimmed = word.trim()
  const stashed = pendingHandoff
  pendingHandoff = null
  return Boolean(trimmed && stashed === trimmed)
}
