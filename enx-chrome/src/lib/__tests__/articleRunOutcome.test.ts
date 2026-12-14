import { ENABLE_OK, failed } from '@/lib/enableOutcome'
import {
  decideArticleText,
  decideLookupArea,
  decideReviewListResult,
  decideWords,
} from '@/lib/articleRunOutcome'

describe('decideLookupArea', () => {
  it('stops with no-article-node when there are no nodes', () => {
    expect(decideLookupArea({ nodeCount: 0 })).toEqual({
      proceed: false,
      outcome: failed('no-article-node'),
    })
  })

  it('continues when there are nodes', () => {
    expect(decideLookupArea({ nodeCount: 2 })).toEqual({ proceed: true })
  })
})

describe('decideArticleText', () => {
  const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ')

  it('proceeds on a few hundred English words with 40 Han characters', () => {
    expect(
      decideArticleText({ text: `${words(300)} ${'字'.repeat(40)}` })
    ).toEqual({ proceed: true })
  })

  it('stops with not-english on 300 Han characters and 10 English words', () => {
    expect(
      decideArticleText({ text: `${'字'.repeat(300)} ${words(10)}` })
    ).toEqual({ proceed: false, outcome: failed('not-english') })
  })

  it('proceeds on a Han-only article when the language check is skipped', () => {
    expect(
      decideArticleText({ text: '字'.repeat(300), skipLanguageCheck: true })
    ).toEqual({ proceed: true })
  })

  it('proceeds with no Han characters, and with equal counts', () => {
    expect(decideArticleText({ text: words(5) })).toEqual({ proceed: true })
    expect(decideArticleText({ text: `${words(3)} 你好吗` })).toEqual({
      proceed: true,
    })
  })
})

describe('decideWords', () => {
  it('stops with no-words when no words were extracted', () => {
    expect(
      decideWords({ wordCount: 0, wholePage: false, textNodeCount: 3 })
    ).toEqual({ proceed: false, outcome: failed('no-words') })
  })

  it('stops with no-words for a whole page with no text nodes', () => {
    expect(
      decideWords({ wordCount: 5, wholePage: true, textNodeCount: 0 })
    ).toEqual({ proceed: false, outcome: failed('no-words') })
  })

  it('continues for an article with words, even with no text nodes', () => {
    expect(
      decideWords({ wordCount: 5, wholePage: false, textNodeCount: 0 })
    ).toEqual({ proceed: true })
  })

  it('continues for a whole page with words and text nodes', () => {
    expect(
      decideWords({ wordCount: 5, wholePage: true, textNodeCount: 1 })
    ).toEqual({ proceed: true })
  })
})

describe('decideReviewListResult', () => {
  it.each(['session-expired', 'account-disabled', 'email-required'] as const)(
    'stops with %s',
    reason => {
      expect(decideReviewListResult({ ok: false, reason })).toEqual({
        proceed: false,
        outcome: failed(reason),
      })
    }
  )

  it.each(['lookup-failed', 'rate-limited'] as const)(
    'continues after %s with prefetch suppressed and the failure as completion',
    reason => {
      expect(decideReviewListResult({ ok: false, reason })).toEqual({
        proceed: true,
        completion: failed(reason),
        prefetchAllowed: false,
      })
    }
  )

  it('continues after a successful list with ENABLE_OK and prefetch allowed', () => {
    expect(decideReviewListResult({ ok: true })).toEqual({
      proceed: true,
      completion: ENABLE_OK,
      prefetchAllowed: true,
    })
  })
})
