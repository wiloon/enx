// Which dictionary senses a side panel word card lists and which it folds
// away (ADR-103 Decision 2).

import {
  cardSenses,
  contextPick,
  foldSenses,
  requestSenses,
} from '../cardSenses'

const english = (...senses: [pos: string, gloss: string][]) =>
  cardSenses({
    explanationLanguage: 'en',
    senses: senses.map(([pos, gloss]) => ({ pos, gloss })),
  })

const chinese = (dictionaryChinese: string) =>
  cardSenses({ dictionaryChinese })

const texts = (senses: { text: string }[]) => senses.map(s => s.text)

describe('cardSenses', () => {
  it('takes the first 8 senses, then drops proper nouns from them', () => {
    const senses = english(
      ['name', 'A surname.'],
      ...Array.from({ length: 9 }, (_, i): [string, string] => [
        'noun',
        `gloss ${i + 1}`,
      ])
    )

    expect(texts(senses)).toEqual(
      Array.from({ length: 7 }, (_, i) => `gloss ${i + 1}`)
    )
  })

  it('keeps proper nouns when every capped sense is one', () => {
    const senses = english(
      ...Array.from({ length: 8 }, (_, i): [string, string] => [
        'name',
        `place ${i + 1}`,
      ]),
      ['noun', 'beyond the cap']
    )

    expect(senses).toHaveLength(8)
    expect(texts(senses)).not.toContain('beyond the cap')
  })

  it('reads each trimmed, non-empty Chinese line as one sense', () => {
    const senses = chinese(
      '  conj. 比; 除…外；与其  \n\n   \nn. [人名] 坦；[地名] 丹\r\n[网络] 然后'
    )

    expect(senses.map(s => [s.pos, s.text])).toEqual([
      ['conj.', 'conj. 比; 除…外；与其'],
      ['', '[网络] 然后'],
    ])
  })

  it('drops a [网络] line only when it also carries a proper-noun tag', () => {
    expect(texts(chinese('[网络] 然后\n[网络] [地名] 丹\n[地名] 丹'))).toEqual([
      '[网络] 然后',
    ])
  })

  it('keeps the example with its English sense', () => {
    expect(
      cardSenses({
        explanationLanguage: 'en',
        senses: [{ pos: 'adj', gloss: 'big.', example: 'A great hall.' }],
      })[0].example
    ).toBe('A great hall.')
  })

  it('is empty for a card with no dictionary senses', () => {
    expect(cardSenses({})).toEqual([])
    expect(cardSenses({ explanationLanguage: 'en' })).toEqual([])
  })
})

describe('foldSenses', () => {
  const split = (...senses: [string, string][]) => {
    const { shown, folded } = foldSenses(english(...senses))
    return {
      shown: shown.map(s => [s.number, s.text]),
      folded: folded.map(s => [s.number, s.text]),
    }
  }

  it('shows the first sense of up to two parts of speech, numbered across both', () => {
    expect(
      split(
        ['conj', 'a'],
        ['conj', 'b'],
        ['prep', 'c'],
        ['adv', 'd'],
        ['prep', 'e']
      )
    ).toEqual({
      shown: [
        [1, 'a'],
        [3, 'c'],
      ],
      folded: [
        [2, 'b'],
        [4, 'd'],
        [5, 'e'],
      ],
    })
  })

  it('fills the second slot of a single part of speech with its next sense', () => {
    expect(split(['noun', 'a'], ['noun', 'b'], ['noun', 'c'])).toEqual({
      shown: [
        [1, 'a'],
        [2, 'b'],
      ],
      folded: [[3, 'c']],
    })
  })

  it('shows a single sense with nothing folded', () => {
    expect(split(['noun', 'a'])).toEqual({ shown: [[1, 'a']], folded: [] })
  })

  it('groups Chinese lines by their abbreviation, unprefixed lines together', () => {
    const { shown } = foldSenses(chinese('一\n二\nvt. 三'))

    expect(texts(shown)).toEqual(['一', 'vt. 三'])
  })

  describe('with a pick', () => {
    const list = english(
      ['conj', 'a'],
      ['conj', 'b'],
      ['prep', 'c'],
      ['adv', 'd']
    )

    it('replaces the second shown sense with a folded pick and folds the displaced one in source order', () => {
      const { shown, folded } = foldSenses(list, 4)
      expect(texts(shown)).toEqual(['a', 'd'])
      expect(texts(folded)).toEqual(['b', 'c'])
    })

    it('leaves a shown pick where it is', () => {
      const { shown, folded } = foldSenses(list, 3)
      expect(texts(shown)).toEqual(['a', 'c'])
      expect(texts(folded)).toEqual(['b', 'd'])
    })

    it('does the same on a one-part-of-speech card filled to two', () => {
      const one = english(['noun', 'a'], ['noun', 'b'], ['noun', 'c'])
      const { shown, folded } = foldSenses(one, 3)
      expect(texts(shown)).toEqual(['a', 'c'])
      expect(texts(folded)).toEqual(['b'])
    })
  })
})

describe('requestSenses', () => {
  const than = {
    explanationLanguage: 'en' as const,
    lemmaNote: 'Form of "be".',
    senses: [
      { pos: 'name', gloss: 'A surname.' },
      { pos: 'conj', gloss: 'in comparison.' },
      { pos: 'prep', gloss: 'compared to.' },
    ],
  }

  it('lists part of speech and gloss, in source order, without proper nouns', () => {
    expect(requestSenses(than)).toEqual({
      dictionarySenses: ['conj: in comparison.', 'prep: compared to.'],
      lemmaNote: 'Form of "be".',
    })
  })

  it('lists whole lines in zh-Hans mode, and keeps a [网络] line', () => {
    expect(
      requestSenses({ dictionaryChinese: 'n. [网络] 网络；网\nn. [人名] 坦' })
    ).toEqual({ dictionarySenses: ['n. [网络] 网络；网'] })
  })

  it('has no list and no lemma note for a card without senses', () => {
    expect(
      requestSenses({ lemmaNote: 'x', explanationLanguage: 'en' })
    ).toEqual({ dictionarySenses: [] })
  })
})

describe('contextPick', () => {
  const card = {
    explanationLanguage: 'en' as const,
    senses: [
      { pos: 'conj', gloss: 'a.' },
      { pos: 'prep', gloss: 'b.' },
    ],
  }
  const sent = ['conj: a.', 'prep: b.']

  it('stores the pick with its list when the list still matches', () => {
    expect(contextPick(card, sent, 2)).toEqual({ pick: 2, senses: sent })
  })

  it('stores nothing for a reordered list, a missing or an out-of-range pick', () => {
    expect(contextPick(card, [...sent].reverse(), 2)).toBeUndefined()
    expect(contextPick(card, sent, undefined)).toBeUndefined()
    expect(contextPick(card, sent, 3)).toBeUndefined()
    expect(contextPick(card, [], 1)).toBeUndefined()
  })
})
