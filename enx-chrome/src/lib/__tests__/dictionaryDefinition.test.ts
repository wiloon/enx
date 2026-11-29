// The definition sent to the model with an AI request (ADR-098 Decision 7).

import { dictionaryDefinition } from '../dictionaryDefinition'

const senses = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    pos: i % 2 ? 'noun' : 'verb',
    gloss: `gloss ${i + 1}.`,
    example: `example ${i + 1}.`,
  }))

describe('dictionaryDefinition', () => {
  it('writes one "pos: gloss" line per sense, in the card order, without examples', () => {
    expect(
      dictionaryDefinition({ explanationLanguage: 'en', senses: senses(3) })
    ).toBe('verb: gloss 1.\nnoun: gloss 2.\nverb: gloss 3.')
  })

  it('keeps at most the 8 senses the side panel card shows', () => {
    const lines = dictionaryDefinition({
      explanationLanguage: 'en',
      senses: senses(10),
    })!.split('\n')

    expect(lines).toHaveLength(8)
    expect(lines[7]).toBe('noun: gloss 8.')
  })

  it('puts the lemma note on the first line', () => {
    expect(
      dictionaryDefinition({
        explanationLanguage: 'en',
        lemmaNote: 'past tense of be',
        senses: senses(1),
      })
    ).toBe('past tense of be\nverb: gloss 1.')
  })

  it('is the Chinese definition, unchanged, for a card without English senses', () => {
    expect(
      dictionaryDefinition({ dictionaryChinese: 'a. 伟大的\nn. 大人物' })
    ).toBe('a. 伟大的\nn. 大人物')
    expect(
      dictionaryDefinition({
        explanationLanguage: 'en',
        senses: [],
        dictionaryChinese: '',
      })
    ).toBe('')
    expect(dictionaryDefinition({})).toBeUndefined()
  })
})
