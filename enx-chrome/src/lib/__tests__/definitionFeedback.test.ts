import {
  buildDefinitionSubmission,
  canSendDefinitionReport,
  definitionSnapshot,
  DEFINITION_SNAPSHOT_MAX_LENGTH,
  SUPPORT_EMAIL,
} from '@/lib/definitionFeedback'
import { pageFeedbackContext } from '@/lib/feedback'
import type { WordData } from '@/types'

const word = (extra: Partial<WordData> = {}): WordData => ({
  Key: 'bank',
  English: 'bank',
  Pronunciation: '',
  Chinese: '银行',
  WordType: 0,
  ...extra,
})

describe('definitionSnapshot', () => {
  it('is the Chinese definition for a zh-Hans word', () => {
    expect(
      definitionSnapshot(word({ ExplanationLanguage: 'zh-Hans' }), [
        { pos: 'n.', gloss: 'ignored' },
      ])
    ).toBe('银行')
  })

  it('is the Chinese definition when the language is absent', () => {
    expect(definitionSnapshot(word(), [])).toBe('银行')
  })

  it('joins the passed senses of an en word, adding the example only when set', () => {
    expect(
      definitionSnapshot(word({ ExplanationLanguage: 'en' }), [
        { pos: 'n.', gloss: 'a place for money', example: 'I went to the bank' },
        { pos: 'n.', gloss: 'a river side', example: '' },
        { pos: 'v.', gloss: 'to tilt' },
      ])
    ).toBe(
      'n. a place for money — I went to the bank\nn. a river side\nv. to tilt'
    )
  })

  it('cuts the result to 4000 code points', () => {
    const gloss = '😀'.repeat(4001)
    const snapshot = definitionSnapshot(word({ ExplanationLanguage: 'en' }), [
      { pos: 'n.', gloss },
    ])
    expect([...snapshot]).toHaveLength(DEFINITION_SNAPSHOT_MAX_LENGTH)
    expect(snapshot.startsWith('n. 😀')).toBe(true)
  })
})

describe('canSendDefinitionReport', () => {
  it('accepts a category alone', () => {
    expect(canSendDefinitionReport({ category: 'wrong_meaning', text: '' })).toBe(
      true
    )
  })

  it('accepts text alone', () => {
    expect(canSendDefinitionReport({ text: 'odd' })).toBe(true)
  })

  it('refuses blank text with no category', () => {
    expect(canSendDefinitionReport({ text: ' \n\t ' })).toBe(false)
  })

  it('refuses text over 2000 code points', () => {
    expect(canSendDefinitionReport({ text: '😀'.repeat(2001) })).toBe(false)
    expect(canSendDefinitionReport({ text: '😀'.repeat(2000) })).toBe(true)
  })

  it('refuses over-long text even with a category', () => {
    expect(
      canSendDefinitionReport({ category: 'other', text: 'a'.repeat(2001) })
    ).toBe(false)
  })
})

describe('buildDefinitionSubmission', () => {
  const base = {
    senses: [],
    text: '  hello  ',
    url: 'https://example.com/a',
    appVersion: '1.2.3',
    browser: 'Chrome',
  }

  it.each([
    ['learning mode off', { learningMode: false, adapter: 'x', choice: 'auto' }],
    ['learning mode on', { learningMode: true, adapter: 'site', choice: 'auto' }],
    [
      'learning mode on, user choice',
      { learningMode: true, adapter: 'site', choice: 'your-choice' },
    ],
  ] as const)('merges the page context: %s', (_name, input) => {
    const page = pageFeedbackContext(input)
    const submission = buildDefinitionSubmission({
      ...base,
      word: word({ Id: 'w1', Origin: 'ai', ExplanationLanguage: 'en' }),
      category: 'wrong_language',
      page,
    })
    expect(submission.context).toEqual({
      appVersion: '1.2.3',
      browser: 'Chrome',
      ...page,
    })
    expect(submission.context.browser).toBeTruthy()
  })

  it('carries the details, trimmed text and url', () => {
    expect(
      buildDefinitionSubmission({
        ...base,
        word: word({ Id: 'w1', Origin: 'ecdict' }),
        category: 'wrong_meaning',
        page: { learningMode: false },
      })
    ).toEqual({
      kind: 'definition',
      text: 'hello',
      url: 'https://example.com/a',
      details: {
        word: 'bank',
        wordId: 'w1',
        origin: 'ecdict',
        explanationLanguage: 'zh-Hans',
        definition: '银行',
        category: 'wrong_meaning',
      },
      context: { appVersion: '1.2.3', browser: 'Chrome', learningMode: false },
    })
  })

  it('omits wordId and category when missing, never null', () => {
    const submission = buildDefinitionSubmission({
      ...base,
      word: word({ Id: '' }),
      page: { learningMode: false },
    })
    expect(submission.details).not.toHaveProperty('wordId')
    expect(submission.details).not.toHaveProperty('category')
    expect(JSON.stringify(submission)).not.toContain('null')
  })

  it('sends empty text for a category-only report and passes a cleared url as ""', () => {
    const submission = buildDefinitionSubmission({
      ...base,
      word: word(),
      category: 'other',
      text: '   ',
      url: '',
      page: { learningMode: false },
    })
    expect(submission.text).toBe('')
    expect(submission.url).toBe('')
  })

  it('passes an unusable edited url through unsanitised', () => {
    const submission = buildDefinitionSubmission({
      ...base,
      word: word(),
      url: 'not a url?token=1',
      page: { learningMode: false },
    })
    expect(submission.url).toBe('not a url?token=1')
  })
})

describe('SUPPORT_EMAIL', () => {
  it('is the support address', () => {
    expect(SUPPORT_EMAIL).toBe('support@catglish.com')
  })
})
