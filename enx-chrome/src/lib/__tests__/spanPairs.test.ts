import { asSpanPairs, resolveSpanPairs } from '../spanPairs'

const pair = (original: string, translation: string) => ({
  original,
  translation,
})

// The display text each resolved pair covers, on both sides.
const covered = (
  original: string,
  translation: string,
  pairs: ReturnType<typeof pair>[]
) =>
  resolveSpanPairs(original, translation, pairs).map(p => [
    original.slice(p.original.start, p.original.end),
    translation.slice(p.translation.start, p.translation.end),
  ])

const MIXED = '他仔细研究himself的用法'

describe('resolveSpanPairs (ADR-103 Decision 5)', () => {
  it.each([
    [
      'an English restatement',
      'He is a brilliant businessperson.',
      'He is very good at business.',
      pair('a brilliant businessperson', 'very good at business'),
    ],
    [
      'a Chinese translation',
      'They work for multinational companies.',
      '他们为跨国公司工作。',
      pair('multinational companies', '跨国公司'),
    ],
  ])(
    'returns the display offsets of a pair in %s',
    (_name, original, translation, found) => {
      expect(covered(original, translation, [found])).toEqual([
        [found.original, found.translation],
      ])
    }
  )

  it('matches across runs of spaces and line breaks, covering the display text', () => {
    const original = 'Pay  him\n\n very\twell.'
    const translation = '给他\n丰厚报酬。'
    expect(
      resolveSpanPairs(original, translation, [
        pair('  him very well ', '他  丰厚'),
      ])
    ).toEqual([
      {
        original: { start: 5, end: 20 },
        translation: { start: 1, end: 5 },
      },
    ])
  })

  it.each([
    ['a blank original', pair(' \n ', 'big')],
    ['a blank translation', pair('Big', '')],
    ['a missing excerpt', pair('Big', 'huge')],
    ['a repeated excerpt', pair('firms', 'big')],
    ['a case mismatch', pair('big', 'big')],
    ['a quote mismatch', pair('“pay”', 'big')],
    ['the interior of an English word', pair('firm', 'big')],
  ])('drops %s', (_name, candidate) => {
    expect(
      resolveSpanPairs('Big firms "pay" firms “well”.', 'big money', [
        candidate,
      ])
    ).toEqual([])
  })

  it('matches straight and curly quotes literally', () => {
    expect(
      covered('She said “no” loudly.', '她说“不”。', [pair('“no”', '“不”')])
    ).toEqual([['“no”', '“不”']])
    expect(
      covered('She said “no” loudly.', '她说“不”。', [pair('"no"', '不')])
    ).toEqual([])
  })

  it('counts overlapping occurrences when checking uniqueness', () => {
    expect(covered('哈哈哈', 'laugh', [pair('哈哈', 'laugh')])).toEqual([])
  })

  it('rejects him inside himself in mixed-script text', () => {
    expect(resolveSpanPairs(MIXED, 'x', [pair('him', 'x')])).toEqual([])
  })

  it.each([
    ['himself', { start: 5, end: 12 }],
    // 究 is the second half of the segment 研究: Han substrings may match.
    ['究', { start: 4, end: 5 }],
  ])('resolves %s in mixed-script text', (excerpt, span) => {
    expect(
      resolveSpanPairs(MIXED, 'x', [pair(excerpt, 'x')]).map(p => p.original)
    ).toEqual([span])
  })

  it('rejects don inside don’t', () => {
    expect(covered('I don’t know.', '我不知道。', [pair('don', '不')])).toEqual(
      []
    )
  })

  it('ignores a non-qualifying occurrence when counting', () => {
    expect(covered('him or himself', '他', [pair('him', '他')])).toEqual([
      ['him', '他'],
    ])
  })

  it.each([
    [
      'the same pair twice',
      [pair('big firms', '大公司'), pair('big firms', '大公司')],
    ],
    [
      'overlapping originals',
      [pair('big firms', '大公司'), pair('firms pay', '支付')],
    ],
    [
      'overlapping translations',
      [pair('big', '大公司'), pair('pay', '公司支')],
    ],
  ])('drops every pair involved in %s and keeps the others', (_name, clash) => {
    const rest = pair('well', '很好')
    for (const pairs of [
      [...clash, rest],
      [rest, ...[...clash].reverse()],
    ]) {
      expect(covered('big firms pay well', '大公司支付很好', pairs)).toEqual([
        ['well', '很好'],
      ])
    }
  })

  it('keeps adjacent ranges', () => {
    expect(
      covered('big firms', '大公司', [
        pair('big', '大'),
        pair(' firms', '公司'),
      ])
    ).toEqual([
      ['big', '大'],
      ['firms', '公司'],
    ])
  })
})

describe('asSpanPairs', () => {
  it('keeps well-formed pairs and reads anything else as none', () => {
    expect(asSpanPairs([pair('a', 'b')])).toEqual([pair('a', 'b')])
    expect(asSpanPairs(undefined)).toEqual([])
    expect(asSpanPairs('pairs')).toEqual([])
    expect(asSpanPairs([pair('a', 'b'), { original: 'c' }])).toEqual([])
    expect(asSpanPairs([null])).toEqual([])
  })
})
