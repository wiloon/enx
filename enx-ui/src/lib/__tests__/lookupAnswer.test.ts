import { aiWordOutcome, lookupAnswer, shownLookupSource } from '../lookupAnswer'

it.each(['w1', undefined])(
  'maps found with Id %s without inventing user state',
  (Id) => {
    expect(
      lookupAnswer('ran', [
        {
          Status: 'found',
          Id,
          English: 'run',
          Chinese: 'v. 跑',
          Source: 'ecdict',
        },
      ])
    ).toEqual({
      kind: 'result',
      word: {
        Id: Id ?? '',
        Key: 'ran',
        English: 'run',
        Chinese: 'v. 跑',
        Pronunciation: '',
        WordType: 0,
        Source: 'ecdict',
      },
    })
  }
)
it.each([
  ['not_found', 'miss'],
  ['failed', 'no-answer'],
])('maps %s to %s', (Status, kind) => {
  expect(lookupAnswer('run', [{ Status }])).toEqual({ kind })
})
it.each(['local', 'ecdict'])('shows admin source %s', (source) =>
  expect(shownLookupSource(source)).toBe(source)
)
it.each(['miss', 'timeout', 'error', undefined, '', 'Local', 'later'])(
  'hides source %s',
  (source) => expect(shownLookupSource(source)).toBeNull()
)

it('carries the base form only when the entry names one', () => {
  const found = { Status: 'found', Id: 'w1', English: 'superseded' }
  expect(
    lookupAnswer('superseded', [{ ...found, Lemma: 'supersede' }])
  ).toHaveProperty('word.Lemma', 'supersede')
  expect(lookupAnswer('superseded', [found])).not.toHaveProperty('word.Lemma')
})

it('passes English-English fields through', () => {
  expect(
    lookupAnswer('left', [
      {
        Status: 'found',
        Id: 'w-left',
        English: 'left',
        ExplanationLanguage: 'en',
        Source: 'wiktionary',
        Senses: [
          { pos: 'n', gloss: 'The west side.', example: 'On the left.' },
        ],
        LemmaNote: 'past tense of leave',
        PronunciationUS: '/lɛft/',
        PronunciationUK: '/left/',
      },
    ])
  ).toEqual({
    kind: 'result',
    word: {
      Id: 'w-left',
      Key: 'left',
      English: 'left',
      Chinese: '',
      Pronunciation: '',
      WordType: 0,
      Source: 'wiktionary',
      ExplanationLanguage: 'en',
      Senses: [{ pos: 'n', gloss: 'The west side.', example: 'On the left.' }],
      LemmaNote: 'past tense of leave',
      PronunciationUS: '/lɛft/',
      PronunciationUK: '/left/',
    },
  })
})

describe('AI fallback on a miss', () => {
  it.each([true, false])('carries CanUse %s and ignores Auto', (CanUse) => {
    expect(
      lookupAnswer('run', [
        { Status: 'not_found', AIFallback: { CanUse, Auto: true } },
      ])
    ).toEqual({ kind: 'miss', aiFallback: { canUse: CanUse } })
  })
  it('offers nothing on a no-answer entry', () => {
    expect(
      lookupAnswer('run', [
        { Status: 'failed', AIFallback: { CanUse: true, Auto: false } },
      ])
    ).toEqual({ kind: 'no-answer' })
  })
})

describe('aiWordOutcome', () => {
  const ok = (data: unknown) => ({ success: true, data })
  const fail = (status: number | undefined, error?: string) => ({
    success: false,
    status,
    error,
  })

  it('maps a found word to a result word', () => {
    expect(
      aiWordOutcome(
        'zorb',
        ok({
          found: true,
          word: { Id: 'w1', English: 'zorb', Chinese: 'n. x' },
        })
      )
    ).toMatchObject({
      kind: 'found',
      word: { Id: 'w1', Key: 'zorb', English: 'zorb' },
    })
  })
  it.each([
    [ok({ found: false }), { kind: 'none' }],
    [ok({ found: true }), { kind: 'none' }],
    [fail(402, 'Insufficient credit.'), { kind: 'credit' }],
    [fail(403, 'x'), { kind: 'not-entitled' }],
    [
      fail(429, 'The AI is cooling down.'),
      { kind: 'rate-limited', message: 'The AI is cooling down.' },
    ],
    [fail(502, 'AI failed.'), { kind: 'unavailable', message: 'AI failed.' }],
    [fail(undefined, 'offline'), { kind: 'unavailable' }],
  ])('maps %j to %j', (response, expected) => {
    expect(aiWordOutcome('zorb', response)).toEqual(expected)
  })
})
