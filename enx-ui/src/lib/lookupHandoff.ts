// One-time handoff from the Home header input to /lookup: Home stashes the
// submitted word with a per-navigation token in sessionStorage and navigates
// to /lookup?word=…&handoff=<token>. Word Lookup consumes and drops the
// handoff before reading the dictionary and strips the token from the URL, so
// reload, Back and Forward, and any direct /lookup?word=… URL (even after an
// interrupted Home navigation) only prefill the input.
export const LOOKUP_HANDOFF_KEY = 'enx-lookup-handoff'
export const LOOKUP_HANDOFF_PARAM = 'handoff'

type WriteStorage = Pick<Storage, 'setItem'>
type ConsumeStorage = Pick<Storage, 'getItem' | 'removeItem'>

type StashedHandoff = {
  word: string
  token: string
}

function defaultStorage(): Storage | undefined {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined
  } catch {
    return undefined
  }
}

function generateHandoffToken(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function lookupHref(word: string, handoffToken?: string): string {
  const base = `/lookup?word=${encodeURIComponent(word.trim())}`
  const token = handoffToken?.trim()
  return token
    ? `${base}&${LOOKUP_HANDOFF_PARAM}=${encodeURIComponent(token)}`
    : base
}

export function stashLookupHandoff(
  word: string,
  storage?: WriteStorage
): string | null {
  const trimmed = word.trim()
  if (!trimmed) return null
  const target = storage ?? defaultStorage()
  if (!target) return null
  const token = generateHandoffToken()
  try {
    const payload: StashedHandoff = { word: trimmed, token }
    target.setItem(LOOKUP_HANDOFF_KEY, JSON.stringify(payload))
    return token
  } catch {
    // Storage unavailable (private browsing, blocked policy, etc.) -- /lookup still prefills.
    return null
  }
}

export function consumeLookupHandoff(
  word: string,
  handoffToken?: string | null,
  storage?: ConsumeStorage
): boolean {
  const trimmedWord = word.trim()
  const trimmedToken = handoffToken?.trim() ?? ''
  if (!trimmedWord || !trimmedToken) return false
  const target = storage ?? defaultStorage()
  if (!target) return false
  let raw: string | null = null
  try {
    raw = target.getItem(LOOKUP_HANDOFF_KEY)
    if (raw !== null) target.removeItem(LOOKUP_HANDOFF_KEY)
  } catch {
    return false
  }
  if (!raw) return false
  try {
    const parsed = JSON.parse(raw) as Partial<StashedHandoff>
    return parsed.word === trimmedWord && parsed.token === trimmedToken
  } catch {
    return false
  }
}
