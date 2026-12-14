import {
  createPanelHistoryStore,
  emptyPanelHistory,
  PANEL_HISTORY_MAX_ENTRIES,
  panelHistoryKey,
  type PlannedRequest,
} from '@/lib/panelHistoryStore'
import {
  findCard,
  findSentence,
  patchCard,
  sentenceCardId,
  type PanelEntry,
  type WordCardData,
  type WordEntry,
} from '@/lib/panelHistory'
import { createFakePanelHistoryDeps } from '@/test/fakePanelHistoryDeps'

const SENTENCE = 'Cats are great.'
const SENTENCE_ID = sentenceCardId(SENTENCE, 'zh-Hans')
const RESTATEMENT = 'Cats are very good.'
const GLOSS = 'a company owning a subsidiary abroad'

const card = (
  word: string,
  extra: Partial<WordCardData> = {}
): WordCardData => ({
  word,
  key: word,
  dictionaryStatus: 'loaded',
  dictionaryChinese: `def of ${word}`,
  contextStatus: 'none',
  ...extra,
})
const top = (word: string, extra: Partial<WordCardData> = {}): WordEntry => ({
  kind: 'word',
  ...card(word, extra),
})
const sentenceWith = (words: WordCardData[]): PanelEntry => ({
  kind: 'sentence',
  id: SENTENCE_ID,
  sentence: SENTENCE,
  clickedWord: '',
  status: 'loaded',
  chinese: RESTATEMENT,
  // The nested test cards carry no language, which reads as zh-Hans.
  chineseLanguage: 'zh-Hans',
  errorMessage: '',
  words,
})
const seeded = async (entries: PanelEntry[]) => {
  const deps = createFakePanelHistoryDeps()
  await deps.storage.set(panelHistoryKey(7), {
    ...emptyPanelHistory(),
    entries,
    nextToken: 10,
  })
  return { deps, store: createPanelHistoryStore(deps) }
}
const topWords = (entries: PanelEntry[]) =>
  entries.map(e => (e.kind === 'word' ? e.word : e.sentence))
const nestedWords = (entries: PanelEntry[]) =>
  findSentence(entries, SENTENCE_ID)!.words.map(w => w.word)
const chinese = async () => 'zh-Hans' as const
const ecp = (word: string) => ({
  Key: word,
  English: word,
  Pronunciation: 'new',
  Chinese: 'new definition',
  WordType: 0,
})
const countOf = (plans: PlannedRequest[], type: PlannedRequest['type']) =>
  plans.filter(p => p.type === type).length

describe('a word clicked in a card or sentence (ADR-103 Decision 4)', () => {
  it('inserts a word clicked in a top-level card directly below it, with one counted plan', async () => {
    const { store } = await seeded([
      top('alpha'),
      top('multinational'),
      top('omega'),
    ])

    const result = await store.clickWord(
      7,
      'Subsidiary',
      GLOSS,
      undefined,
      chinese,
      'multinational'
    )

    expect(topWords(result.state.entries)).toEqual([
      'alpha',
      'multinational',
      'subsidiary',
      'omega',
    ])
    expect(result.state.entries[2]).toMatchObject({
      contextSentence: GLOSS,
      contextStatus: 'loading',
      dictionaryStatus: 'loading',
    })
    expect(result.plan).toEqual([
      {
        type: 'fetchWordContext',
        word: 'subsidiary',
        sentence: GLOSS,
        sentenceId: undefined,
        key: 'subsidiary',
        token: 11,
        counts: true,
        explanationLanguage: 'zh-Hans',
      },
    ])
  })

  it('inserts below the clicked card inside a sentence card, and at its top for a restatement click', async () => {
    const { store } = await seeded([
      sentenceWith([card('multinational'), card('omega')]),
    ])

    const below = await store.clickWord(
      7,
      'subsidiary',
      GLOSS,
      SENTENCE_ID,
      chinese,
      'multinational'
    )
    expect(nestedWords(below.state.entries)).toEqual([
      'multinational',
      'subsidiary',
      'omega',
    ])

    const restated = await store.clickWord(
      7,
      'good',
      RESTATEMENT,
      SENTENCE_ID,
      chinese
    )
    const first = findSentence(restated.state.entries, SENTENCE_ID)!.words[0]
    expect(first.word).toBe('good')
    expect(first.contextSentence).toBe(RESTATEMENT)

    const original = await store.clickWord(
      7,
      'cats',
      SENTENCE,
      SENTENCE_ID,
      chinese
    )
    expect(
      findSentence(original.state.entries, SENTENCE_ID)!.words[0]
        .contextSentence
    ).toBeUndefined()
  })

  it('moves a matching card from below to directly beneath the clicked card, reusing its data', async () => {
    const inFlight = top('subsidiary', {
      contextStatus: 'loading',
      token: 3,
      startedAt: Date.now(),
      contextSentence: 'first text',
    })
    const { store } = await seeded([top('multinational'), top('omega'), inFlight])

    const result = await store.clickWord(
      7,
      'subsidiary',
      GLOSS,
      undefined,
      chinese,
      'multinational'
    )

    expect(result.plan).toEqual([])
    expect(topWords(result.state.entries)).toEqual([
      'multinational',
      'subsidiary',
      'omega',
    ])
    expect(result.state.entries[1]).toEqual(inFlight)
  })

  it('moves a matching card to the front for a click in the sentence', async () => {
    const good = card('good', {
      contextStatus: 'loaded',
      contextChinese: 'fine',
    })
    const { store } = await seeded([sentenceWith([card('omega'), good])])

    const result = await store.clickWord(
      7,
      'good',
      RESTATEMENT,
      SENTENCE_ID,
      chinese
    )

    expect(result.plan).toEqual([])
    expect(findSentence(result.state.entries, SENTENCE_ID)!.words).toEqual([
      good,
      card('omega'),
    ])
  })

  it('leaves the clicked card itself, or a match above it, in place; only the latter flashes', async () => {
    const entries = [top('subsidiary'), top('omega'), top('multinational')]
    const { store } = await seeded(entries)
    const click = (word: string) =>
      store.clickWord(7, word, GLOSS, undefined, chinese, 'multinational')

    const above = await click('subsidiary')
    expect(above.plan).toEqual([])
    expect(above.flash).toBe('subsidiary')
    expect(above.state.entries).toEqual(entries)

    const self = await click('multinational')
    expect(self.plan).toEqual([])
    expect(self.flash).toBeUndefined()
    expect(self.state.entries).toEqual(entries)
  })

  it('drops a click whose source sentence or card is gone', async () => {
    const entries = [top('omega')]
    const { store } = await seeded(entries)

    for (const [sentenceId, source] of [
      [SENTENCE_ID, undefined],
      [SENTENCE_ID, 'multinational'],
      [undefined, 'multinational'],
    ]) {
      const result = await store.clickWord(
        7,
        'cats',
        GLOSS,
        sentenceId,
        chinese,
        source
      )
      expect(result.plan).toEqual([])
      expect(result.state.entries).toEqual(entries)
    }
  })

  it('creates one card and one plan for concurrent clicks on the same target', async () => {
    const { deps, store } = await seeded([top('multinational')])

    const results = await Promise.all(
      [store, createPanelHistoryStore(deps)].map(s =>
        s.clickWord(7, 'subsidiary', GLOSS, undefined, chinese, 'multinational')
      )
    )

    expect(results.flatMap(r => r.plan)).toHaveLength(1)
    expect(topWords((await store.read(7)).entries)).toEqual([
      'multinational',
      'subsidiary',
    ])
  })

  it('keeps 101 cards through writebacks and trims at the next ordinary top-level insertion', async () => {
    const { store } = await seeded(
      Array.from({ length: PANEL_HISTORY_MAX_ENTRIES }, (_, i) => top(`w${i}`))
    )

    const clicked = await store.clickWord(
      7,
      'subsidiary',
      GLOSS,
      undefined,
      chinese,
      'w99'
    )
    expect(clicked.plan).toHaveLength(1)
    expect(clicked.state.entries).toHaveLength(101)
    expect(topWords(clicked.state.entries).slice(-2)).toEqual([
      'w99',
      'subsidiary',
    ])

    const written = await store.patchEntries(7, entries =>
      patchCard(
        entries,
        undefined,
        'subsidiary',
        { contextStatus: 'loaded' },
        11
      )
    )
    expect(written.state.entries).toHaveLength(101)
    // A page lookup of a shown word inserts nothing.
    const moved = await store.claimPageWordEvent(7, {
      eventId: 'p-1',
      word: 'w5',
      ecp: ecp('w5'),
    })
    expect(moved.state.entries).toHaveLength(101)

    const inserted = await store.claimPageWordEvent(7, {
      eventId: 'p-2',
      word: 'fresh',
      ecp: ecp('fresh'),
    })
    expect(inserted.state.entries).toHaveLength(PANEL_HISTORY_MAX_ENTRIES)
  })

  it('retries a card made from the restatement with the restatement, after reopening', async () => {
    const { deps, store } = await seeded([sentenceWith([])])
    await store.clickWord(7, 'good', RESTATEMENT, SENTENCE_ID, chinese)
    await store.patchEntries(7, entries =>
      patchCard(
        entries,
        SENTENCE_ID,
        'good',
        { contextStatus: 'error', dictionaryStatus: 'loaded' },
        11
      )
    )

    const retried = await createPanelHistoryStore(deps).retryContext(
      7,
      SENTENCE_ID,
      'good'
    )

    expect(retried.plan).toEqual([
      expect.objectContaining({
        type: 'fetchContextTranslation',
        sentence: RESTATEMENT,
      }),
    ])
  })

  it('uses saved context on sentence Retry and resend, and the original for older cards', async () => {
    const failed = (word: string, extra: Partial<WordCardData> = {}) =>
      card(word, { contextStatus: 'error', ...extra })
    const words = [failed('good', { contextSentence: GLOSS }), failed('cats')]
    const sentencesOf = (plan: PlannedRequest[]) =>
      plan.flatMap(p =>
        p.type === 'fetchContextTranslation' ? [[p.word, p.sentence]] : []
      )

    const retry = await seeded([sentenceWith(words)])
    const retried = await retry.store.retrySentence(7, SENTENCE_ID)
    expect(sentencesOf(retried.plan)).toEqual([
      ['good', GLOSS],
      ['cats', SENTENCE],
    ])

    for (const [anchor, expected] of [
      ['good', GLOSS],
      ['cats', SENTENCE],
    ]) {
      const resend = await seeded([sentenceWith(words)])
      const result = await resend.store.claimSentenceEvent(7, {
        eventId: 'again',
        sentence: SENTENCE,
        word: anchor,
      })
      expect(sentencesOf(result.plan)).toEqual([[anchor, expected]])
    }
  })

  it('keeps the gloss of a loaded anchor card on resend', async () => {
    const loaded = card('good', {
      contextStatus: 'loaded',
      contextChinese: 'kept',
    })
    const { store } = await seeded([sentenceWith([loaded])])

    const result = await store.claimSentenceEvent(7, {
      eventId: 'again',
      sentence: SENTENCE,
      word: 'good',
    })

    expect(countOf(result.plan, 'fetchContextTranslation')).toBe(0)
    expect(findSentence(result.state.entries, SENTENCE_ID)!.words[0]).toEqual(
      loaded
    )
  })

  const halves: [WordCardData['contextStatus'], Partial<WordCardData>][] = [
    ['loaded', { contextChinese: 'fine', contextLanguage: 'en' }],
    ['error', { contextError: 'boom', contextSessionExpired: true }],
    ['loading', {}],
  ]
  it.each(halves)(
    'keeps a %s context half when a page lookup or re-read matches the card',
    async (status, extra) => {
      for (const reread of [false, true]) {
        const { store } = await seeded([top('multinational')])
        await store.clickWord(
          7,
          'subsidiary',
          GLOSS,
          undefined,
          chinese,
          'multinational'
        )
        const setUp = await store.patchEntries(7, entries =>
          patchCard(entries, undefined, 'subsidiary', {
            contextStatus: status,
            loadCount: 4,
            ...extra,
          })
        )
        const before = findCard(setUp.state.entries, undefined, 'subsidiary')!

        const result = await store.claimPageWordEvent(7, {
          eventId: 'page',
          word: 'subsidiary',
          reread,
          ecp: { ...ecp('subsidiary'), ...(!reread && { LoadCount: 5 }) },
        })

        expect(result.plan).toEqual([])
        expect(topWords(result.state.entries)).toEqual([
          'subsidiary',
          'multinational',
        ])
        expect(result.state.entries[0]).toEqual({
          ...before,
          pronunciation: 'new',
          dictionaryChinese: 'new definition',
          explanationLanguage: 'zh-Hans',
          dictionaryStatus: 'loaded',
          loadCount: reread ? 4 : 5,
        })

        if (status === 'error') {
          const retried = await store.retryContext(7, undefined, 'subsidiary')
          expect(retried.plan).toEqual([
            expect.objectContaining({ sentence: GLOSS }),
          ])
        }
        if (status === 'loading') {
          const settled = await store.patchEntries(7, entries =>
            patchCard(
              entries,
              undefined,
              'subsidiary',
              { contextStatus: 'loaded' },
              11
            )
          )
          expect(settled.state.entries[0]).toMatchObject({
            contextStatus: 'loaded',
          })
        }

        const sent = await store.claimSentenceEvent(7, {
          eventId: 's',
          sentence: 'The subsidiary closed.',
          word: '',
        })
        expect(countOf(sent.plan, 'translateSentence')).toBe(1)
        expect(topWords(sent.state.entries)).toContain('subsidiary')
      }
    }
  )
})
