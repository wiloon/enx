// One-time handoff from the Home header input to /lookup: Home stashes the
// submitted word in sessionStorage and navigates to /lookup?word=…. Word Lookup
// consumes and drops the handoff before reading the dictionary, so reload, Back
// and Forward, and any direct /lookup?word=… URL only prefill the input.
export const LOOKUP_HANDOFF_KEY = 'enx-lookup-handoff'

type WriteStorage = Pick<Storage, 'setItem'>
type ConsumeStorage = Pick<Storage, 'getItem' | 'removeItem'>

function defaultStorage(): Storage | undefined {
  return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined
}

export function lookupHref(word: string): string {
  return `/lookup?word=${encodeURIComponent(word.trim())}`
}

export function stashLookupHandoff(
  word: string,
  storage: WriteStorage | undefined = defaultStorage()
): void {
  const trimmed = word.trim()
  if (!trimmed || !storage) return
  try {
    storage.setItem(LOOKUP_HANDOFF_KEY, trimmed)
  } catch {
    // Storage unavailable (private browsing, etc.) -- /lookup still prefills.
  }
}

export function consumeLookupHandoff(
  word: string,
  storage: ConsumeStorage | undefined = defaultStorage()
): boolean {
  if (!storage) return false
  let stashed: string | null = null
  try {
    stashed = storage.getItem(LOOKUP_HANDOFF_KEY)
    if (stashed !== null) storage.removeItem(LOOKUP_HANDOFF_KEY)
  } catch {
    return false
  }
  const trimmed = word.trim()
  return trimmed !== '' && stashed === trimmed
}
