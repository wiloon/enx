import { describe, expect, it } from 'vitest'
import {
  phraseLookupMessage,
  sentenceTranslationMessage,
} from './openSentencePanelMessages'

describe('sentenceTranslationMessage (hover and drag-select)', () => {
  it('carries the visit language when set', () => {
    const message = sentenceTranslationMessage('A b c.', [], 'en')
    expect(message).toMatchObject({
      type: 'openSentencePanel',
      sentence: 'A b c.',
      explanationLanguage: 'en',
    })
  })

  it('leaves the language out when unset', () => {
    const message = sentenceTranslationMessage('A b c.', [], undefined)
    expect(message).not.toHaveProperty('explanationLanguage')
  })
})

describe('phraseLookupMessage', () => {
  it('carries the visit language when set', () => {
    const message = phraseLookupMessage('b c', 'A b c.', 'zh-Hant')
    expect(message).toMatchObject({
      type: 'openSentencePanel',
      phrase: 'b c',
      sentence: 'A b c.',
      explanationLanguage: 'zh-Hant',
    })
  })

  it('leaves the language out when unset', () => {
    const message = phraseLookupMessage('b c', 'A b c.', undefined)
    expect(message).not.toHaveProperty('explanationLanguage')
  })
})
