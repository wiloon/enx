import { withBlockedSessionStorage } from '@/test-utils/blockedStorage'
import {
  LOOKUP_HANDOFF_KEY,
  LOOKUP_HANDOFF_PARAM,
  consumeLookupHandoff,
  lookupHref,
  stashLookupHandoff,
} from '../lookupHandoff'

describe('lookupHandoff', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  it('builds a /lookup URL with the trimmed word and optional handoff token', () => {
    expect(lookupHref('  serendipity  ')).toBe('/lookup?word=serendipity')
    expect(lookupHref("dog's")).toBe("/lookup?word=dog's")
    expect(lookupHref('a&b=c')).toBe('/lookup?word=a%26b%3Dc')
    expect(lookupHref('  serendipity  ', 'tok-1')).toBe(
      `/lookup?word=serendipity&${LOOKUP_HANDOFF_PARAM}=tok-1`
    )
  })

  it('consumes a matching navigation-bound handoff once and drops it immediately', () => {
    const token = stashLookupHandoff('  Scratchpad  ')
    expect(token).toBeTruthy()
    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBe(
      JSON.stringify({ word: 'Scratchpad', token })
    )

    expect(consumeLookupHandoff('Scratchpad', token)).toBe(true)
    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBeNull()
    expect(consumeLookupHandoff('Scratchpad', token)).toBe(false)
  })

  it('does not consume a leftover handoff when opened via a direct URL without a token', () => {
    const token = stashLookupHandoff('Scratchpad')
    expect(token).toBeTruthy()

    expect(consumeLookupHandoff('Scratchpad')).toBe(false)
    expect(consumeLookupHandoff('Scratchpad', '')).toBe(false)
    expect(consumeLookupHandoff('Scratchpad', null)).toBe(false)
  })

  it('returns false and clears any stale handoff when the word or token does not match', () => {
    const token = stashLookupHandoff('apple')
    expect(consumeLookupHandoff('banana', token)).toBe(false)
    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBeNull()

    stashLookupHandoff('apple')
    expect(consumeLookupHandoff('apple', 'wrong-token')).toBe(false)
    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBeNull()
  })

  it('returns false for a blank word or when nothing was stashed', () => {
    expect(consumeLookupHandoff('apple', 'tok-1')).toBe(false)

    expect(stashLookupHandoff('   ')).toBeNull()
    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBeNull()
    expect(consumeLookupHandoff('', 'tok-1')).toBe(false)
  })

  it('degrades quietly when storage methods throw', () => {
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

    expect(stashLookupHandoff('apple', brokenStorage)).toBeNull()
    expect(consumeLookupHandoff('apple', 'tok-1', brokenStorage)).toBe(false)
  })

  it('degrades quietly when reading window.sessionStorage itself throws', async () => {
    await withBlockedSessionStorage(() => {
      expect(stashLookupHandoff('apple')).toBeNull()
      expect(consumeLookupHandoff('apple', 'tok-1')).toBe(false)
      expect(consumeLookupHandoff('apple')).toBe(false)
    })
  })
})
