import { readAnywayBypass, readAnywayOffer } from '@/lib/readAnyway'

const tab = { id: 4, url: 'https://example.com/a' }

describe('readAnywayOffer', () => {
  it('records the tab, URL and document token for a not-english failure', () => {
    expect(
      readAnywayOffer(tab, { reason: 'not-english', documentToken: 'doc-1' })
    ).toEqual({ tabId: 4, url: 'https://example.com/a', token: 'doc-1' })
  })

  it('offers nothing for any other reason', () => {
    expect(
      readAnywayOffer(tab, { reason: 'no-words', documentToken: 'doc-1' })
    ).toBeNull()
    expect(readAnywayOffer(tab, {})).toBeNull()
  })

  it('offers nothing without a token or a tab URL', () => {
    expect(readAnywayOffer(tab, { reason: 'not-english' })).toBeNull()
    expect(
      readAnywayOffer(
        { id: 4 },
        { reason: 'not-english', documentToken: 'doc-1' }
      )
    ).toBeNull()
  })
})

describe('readAnywayBypass', () => {
  const offer = { tabId: 4, url: 'https://example.com/a', token: 'doc-1' }

  it('returns the token while the tab still shows the rejected URL', () => {
    expect(readAnywayBypass(offer, tab)).toEqual({ documentToken: 'doc-1' })
  })

  it('returns nothing once the tab shows another URL or is another tab', () => {
    expect(
      readAnywayBypass(offer, { id: 4, url: 'https://example.com/b' })
    ).toBeUndefined()
    expect(readAnywayBypass(offer, { id: 5, url: tab.url })).toBeUndefined()
  })
})
