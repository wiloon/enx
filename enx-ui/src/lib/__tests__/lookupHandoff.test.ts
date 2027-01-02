import {
  LOOKUP_HANDOFF_KEY,
  consumeLookupHandoff,
  lookupHref,
  stashLookupHandoff,
} from '../lookupHandoff'

describe('lookupHandoff', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  it('builds a /lookup URL with the trimmed and encoded word', () => {
    expect(lookupHref('  serendipity  ')).toBe('/lookup?word=serendipity')
    expect(lookupHref("dog's")).toBe("/lookup?word=dog's")
    expect(lookupHref('a&b=c')).toBe('/lookup?word=a%26b%3Dc')
  })

  it('consumes a matching handoff once and drops it immediately', () => {
    stashLookupHandoff('  Scratchpad  ')
    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBe('Scratchpad')

    expect(consumeLookupHandoff('Scratchpad')).toBe(true)
    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBeNull()
    expect(consumeLookupHandoff('Scratchpad')).toBe(false)
  })

  it('returns false and clears any stale handoff when the word does not match', () => {
    stashLookupHandoff('apple')

    expect(consumeLookupHandoff('banana')).toBe(false)
    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBeNull()
  })

  it('returns false for a blank word or when nothing was stashed', () => {
    expect(consumeLookupHandoff('apple')).toBe(false)

    stashLookupHandoff('   ')
    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBeNull()
    expect(consumeLookupHandoff('')).toBe(false)
  })

  it('degrades quietly when storage throws', () => {
    const brokenStorage = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    }

    expect(() => stashLookupHandoff('apple', brokenStorage)).not.toThrow()
    expect(consumeLookupHandoff('apple', brokenStorage)).toBe(false)
  })
})
