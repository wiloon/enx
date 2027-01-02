import {
  clearLookupHandoff,
  consumeLookupHandoff,
  lookupHref,
  stashLookupHandoff,
} from '../lookupHandoff'

describe('lookupHandoff', () => {
  beforeEach(() => {
    clearLookupHandoff()
  })

  it('builds a clean /lookup URL with only the trimmed word', () => {
    expect(lookupHref('  serendipity  ')).toBe('/lookup?word=serendipity')
    expect(lookupHref("dog's")).toBe("/lookup?word=dog's")
    expect(lookupHref('a&b=c')).toBe('/lookup?word=a%26b%3Dc')
  })

  it('consumes a matching in-memory handoff once and drops it immediately', () => {
    expect(stashLookupHandoff('  Scratchpad  ')).toBe(true)

    expect(consumeLookupHandoff('Scratchpad')).toBe(true)
    expect(consumeLookupHandoff('Scratchpad')).toBe(false)
  })

  it('drops a pending handoff when cleared before Word Lookup mounts', () => {
    expect(stashLookupHandoff('Scratchpad')).toBe(true)

    clearLookupHandoff()

    expect(consumeLookupHandoff('Scratchpad')).toBe(false)
  })

  it('returns false and clears any stale handoff when the word does not match', () => {
    expect(stashLookupHandoff('apple')).toBe(true)
    expect(consumeLookupHandoff('banana')).toBe(false)
    expect(consumeLookupHandoff('apple')).toBe(false)
  })

  it('returns false and clears any pending handoff for a blank word or empty state', () => {
    expect(consumeLookupHandoff('apple')).toBe(false)

    expect(stashLookupHandoff('apple')).toBe(true)
    expect(stashLookupHandoff('   ')).toBe(false)
    expect(consumeLookupHandoff('apple')).toBe(false)

    expect(stashLookupHandoff('apple')).toBe(true)
    expect(consumeLookupHandoff('   ')).toBe(false)
    expect(consumeLookupHandoff('apple')).toBe(false)
  })
})
