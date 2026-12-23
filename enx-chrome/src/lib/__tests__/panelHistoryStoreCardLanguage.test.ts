// ADR-159: explicit word clicks follow the current explanation language;
// automatic and retry requests keep the original card language.

import {
  createPanelHistoryStore,
  emptyPanelHistory,
  panelHistoryKey,
  type CombinedPlan,
  type PlannedRequest,
} from '@/lib/panelHistoryStore'
import {
  findCard,
  findSentence,
  sentenceCardId,
  topLevelPhraseCardKey,
  wordCardId,
  type PanelEntry,
  type SentenceEntry,
  type WordCardData,
  type WordEntry,
} from '@/lib/panelHistory'
import type { ExplanationLanguage } from '@/lib/assumedExplanationLanguage'
import { createFakePanelHistoryDeps } from '@/test/fakePanelHistoryDeps'

const SENTENCE = 'Cats are great.'
const SENTENCE_ID = sentenceCardId(SENTENCE)
const ZH_ID = sentenceCardId(SENTENCE, 'zh-Hans')
const TAB = 7

const asking =
  (language: ExplanationLanguage) => async () =>
    language

const word = (
  text: string,
  extra: Partial<WordCardData> = {}
): WordCardData => ({
  word: text,
  key: text,
  dictionaryStatus: 'loaded',
  dictionaryChinese: `def of ${text}`,
  contextStatus: 'none',
  ...extra,
})
const topWord = (text: string, extra: Partial<WordCardData> = {}): WordEntry => ({
  kind: 'word',
  ...word(text, extra),
})
const sentence = (
  extra: Partial<SentenceEntry> = {},
  words: WordCardData[] = []
): SentenceEntry => ({
  kind: 'sentence',
  id: SENTENCE_ID,
  sentence: SENTENCE,
  clickedWord: '',
  status: 'loaded',
  chinese: 'cats',
  errorMessage: '',
  words,
  ...extra,
})

const seeded = async (entries: PanelEntry[]) => {
  const deps = createFakePanelHistoryDeps()
  await deps.storage.set(panelHistoryKey(TAB), {
    ...emptyPanelHistory(),
    entries,
    nextToken: 10,
  })
  return createPanelHistoryStore(deps)
}

const sent = (plan: PlannedRequest[]) =>
  plan.map(p => ({ type: p.type, language: p.explanationLanguage }))

describe('clickWord uses the current explanation language', () => {
  it.each([
    ['zh-Hans', 'en'],
    ['en', 'zh-Hans'],
  ] as const)(
    'a word in a %s sentence card is asked in the current %s language',
    async (card, preference) => {
      const store = await seeded([sentence({ chineseLanguage: card })])
      const result = await store.clickWord(
        TAB,
        'cats',
        SENTENCE,
        SENTENCE_ID,
        preference
      )
      expect(sent(result.plan)).toEqual([
        { type: 'fetchWordContext', language: preference },
      ])
      const nested = findSentence(result.state.entries, SENTENCE_ID)!.words
      expect(nested).toHaveLength(1)
      expect(nested[0].explanationLanguage).toBe(preference)
      const second = await store.clickWord(TAB, 'cats', SENTENCE, SENTENCE_ID, card)
      expect(sent(second.plan)).toEqual([{ type: 'fetchWordContext', language: card }])
      const again = await store.clickWord(TAB, 'cats', SENTENCE, SENTENCE_ID, preference)
      expect(again.plan).toEqual([])
      expect(findSentence(again.state.entries, SENTENCE_ID)).toMatchObject({
        chinese: 'cats', chineseLanguage: card, words: [
          expect.objectContaining({ explanationLanguage: preference }),
          expect.objectContaining({ explanationLanguage: card }),
        ],
      })
    }
  )

  it.each(['en', 'zh-Hans'] as const)('reuses a loading %s variant and flashes its group above the source', async language => {
    const other = language === 'en' ? 'zh-Hans' : 'en'
    const store = await seeded([sentence({}, [
      word('cats', { explanationLanguage: other }),
      word('alpha'),
      word('cats', { explanationLanguage: language, contextStatus: 'loading' }),
    ])])
    const result = await store.clickWord(TAB, 'cats', 'alpha cats', SENTENCE_ID, language, 'alpha')
    expect(result.plan).toEqual([])
    expect(result.flash).toBe(wordCardId('cats', language))
    expect(findSentence(result.state.entries, SENTENCE_ID)!.words.map(w => w.word)).toEqual(['cats', 'alpha', 'cats'])
  })

  it.each(['en', 'zh-Hans'] as const)('flashes the top-level %s variant when its group is above the source', async language => {
    const entries = [topWord('cats'), topWord('alpha'), topWord('cats', { explanationLanguage: 'en' })]
    const store = await seeded(entries)
    const result = await store.clickWord(TAB, 'cats', 'alpha cats', undefined, language, 'alpha')
    expect(result.plan).toEqual([])
    expect(result.flash).toBe(wordCardId('cats', language))
    expect(result.state.entries).toEqual(entries)
  })

  it('inserts a missing top-level variant directly below the visible source group', async () => {
    const source = topWord('alpha')
    const sourceEnglish = topWord('alpha', { explanationLanguage: 'en' })
    const target = topWord('cats')
    const between = sentence()
    const store = await seeded([source, between, sourceEnglish, target])
    const result = await store.clickWord(TAB, 'cats', 'alpha cats', undefined, 'en', wordCardId('alpha', 'en'))
    expect(result.plan).toEqual([expect.objectContaining({ type: 'fetchWordContext', explanationLanguage: 'en', counts: true })])
    expect(result.state.entries).toEqual([
      source, target, expect.objectContaining({ word: 'cats', explanationLanguage: 'en' }), between, sourceEnglish,
    ])
  })

  it('adds only the missing language to a group above and flashes it', async () => {
    const store = await seeded([sentence({}, [word('cats'), word('alpha')])])
    const result = await store.clickWord(TAB, 'cats', 'alpha cats', SENTENCE_ID, 'en', 'alpha')
    expect(sent(result.plan)).toEqual([{ type: 'fetchWordContext', language: 'en' }])
    expect(result.flash).toBe(wordCardId('cats', 'en'))
    expect(findSentence(result.state.entries, SENTENCE_ID)!.words.map(w => w.word)).toEqual(['cats', 'cats', 'alpha'])
  })

  it('moves a nonadjacent group below the source together', async () => {
    const store = await seeded([sentence({}, [
      word('alpha'), word('beta'), word('cats'), word('gamma'),
      word('cats', { explanationLanguage: 'en' }), word('delta'),
    ])])
    const result = await store.clickWord(TAB, 'cats', 'alpha cats', SENTENCE_ID, 'en', 'alpha')
    expect(result.plan).toEqual([])
    expect(findSentence(result.state.entries, SENTENCE_ID)!.words.map(w => w.word)).toEqual(['alpha', 'cats', 'cats', 'beta', 'gamma', 'delta'])
  })

  it('a word clicked inside an en word card is asked in the current zh-Hans', async () => {
    const source = topWord('alpha', { explanationLanguage: 'en' })
    const store = await seeded([source])
    const result = await store.clickWord(
      TAB,
      'beta',
      'alpha beta',
      undefined,
      'zh-Hans',
      wordCardId('alpha', 'en')
    )
    expect(sent(result.plan)).toEqual([
      { type: 'fetchWordContext', language: 'zh-Hans' },
    ])
    const added = result.state.entries.find(
      e => e.kind === 'word' && e.key === 'beta'
    ) as WordEntry
    expect(added.explanationLanguage).toBe('zh-Hans')
  })

  it('a sentence from legacy history asks in the current en language', async () => {
    const store = await seeded([sentence()])
    const result = await store.clickWord(
      TAB,
      'cats',
      SENTENCE,
      SENTENCE_ID,
      'en'
    )
    expect(sent(result.plan)).toEqual([
      { type: 'fetchWordContext', language: 'en' },
    ])
  })
})

describe('Retry uses the language of the card', () => {
  it.each(['retry', 'resend'] as const)('%s combines only absorbed cards in the sentence language', async action => {
    const failed = { absorbed: true, contextStatus: 'error' as const }
    const store = await seeded([sentence({ status: 'error', chineseLanguage: 'en' }, [
      word('cats', { ...failed, explanationLanguage: 'en' }),
      word('cats', failed),
    ])])
    const result = action === 'retry'
      ? await store.retrySentence(TAB, SENTENCE_ID)
      : await store.claimSentenceEvent(TAB, { eventId: 'resend', sentence: SENTENCE, word: '' }, asking('en'))
    expect(sent(result.plan)).toEqual([{ type: 'translateSentenceWithWords', language: 'en' }])
    expect((result.plan[0] as CombinedPlan).words).toHaveLength(1)
    expect(findCard(result.state.entries, SENTENCE_ID, 'cats')?.contextStatus).toBe('error')
    const applied = await store.applySentenceWithWords(TAB, result.plan[0] as CombinedPlan, {
      success: true, chinese: 'Cats are great', explanationLanguage: 'en',
      words: [{ word: 'cats', chinese: 'felines', why: '' }],
    })
    expect(findCard(applied.state.entries, SENTENCE_ID, wordCardId('cats', 'en'))).toMatchObject({
      contextStatus: 'loaded', contextChinese: 'felines', explanationLanguage: 'en',
    })
    expect(findCard(applied.state.entries, SENTENCE_ID, 'cats')?.contextStatus).toBe('error')
    const retry = await store.retryContext(TAB, SENTENCE_ID, 'cats')
    expect(sent(retry.plan)).toEqual([{ type: 'fetchContextTranslation', language: 'zh-Hans' }])
    expect(findCard(retry.state.entries, SENTENCE_ID, 'cats')?.contextStatus).toBe('loading')
  })

  it.each(['en', 'zh-Hans'] as const)(
    'a %s sentence card that never got a reply retries in its language',
    async language => {
      const store = await seeded([])
      const claimed = await store.claimSentenceEvent(
        TAB,
        { eventId: 'e1', sentence: SENTENCE, word: '' },
        asking(language)
      )
      const failed = await store.patchEntries(TAB, entries =>
        entries.map(e =>
          e.kind === 'sentence' ? { ...e, status: 'error' as const } : e
        )
      )
      const id = sentenceCardId(SENTENCE, language)
      expect(findSentence(failed.state.entries, id)!.chineseLanguage)
        .toBe(language)
      expect(claimed.committed).toBe(true)
      const retry = await store.retrySentence(TAB, id)
      expect(sent(retry.plan)).toEqual([
        { type: 'translateSentence', language },
      ])
    }
  )

  it('a failed en phrase card retries in en', async () => {
    const store = await seeded([])
    await store.upsertPhrase(
      TAB,
      'a piece of cake',
      SENTENCE,
      undefined,
      asking('en')
    )
    const key = topLevelPhraseCardKey('a piece of cake', SENTENCE)
    await store.patchEntries(TAB, entries =>
      entries.map(e =>
        e.kind === 'word' && e.key === key
          ? { ...e, contextStatus: 'error' as const }
          : e
      )
    )
    const retry = await store.retryContext(
      TAB,
      undefined,
      wordCardId(key, 'en')
    )
    expect(sent(retry.plan)).toEqual([
      { type: 'fetchContextTranslation', language: 'en' },
    ])
  })

  it('a phrase card from history with only contextLanguage retries in that language', async () => {
    const key = topLevelPhraseCardKey('a piece of cake', SENTENCE)
    const store = await seeded([
      topWord('a piece of cake', {
        key,
        dictionaryStatus: 'none',
        contextStatus: 'error',
        contextLanguage: 'en',
        contextSentence: SENTENCE,
      }),
    ])
    const retry = await store.retryContext(TAB, undefined, key)
    expect(sent(retry.plan)).toEqual([
      { type: 'fetchContextTranslation', language: 'en' },
    ])
  })

  it('a card from history with no language field retries in zh-Hans', async () => {
    const store = await seeded([
      topWord('alpha', { contextStatus: 'error', contextSentence: SENTENCE }),
    ])
    const retry = await store.retryContext(TAB, undefined, 'alpha')
    expect(sent(retry.plan)).toEqual([
      { type: 'fetchContextTranslation', language: 'zh-Hans' },
    ])
  })

  it('retryDictionary on an en card asks in en', async () => {
    const id = wordCardId('alpha', 'en')
    const store = await seeded([
      topWord('alpha', {
        explanationLanguage: 'en',
        dictionaryStatus: 'error',
      }),
    ])
    const retry = await store.retryDictionary(TAB, undefined, id)
    expect(sent(retry.plan)).toEqual([
      { type: 'fetchDictionary', language: 'en' },
    ])
  })

  it('retryContext with a failed dictionary on an en card asks the whole chain in en', async () => {
    const id = wordCardId('alpha', 'en')
    const store = await seeded([
      topWord('alpha', {
        explanationLanguage: 'en',
        dictionaryStatus: 'error',
        contextStatus: 'error',
        contextSentence: SENTENCE,
      }),
    ])
    const retry = await store.retryContext(TAB, undefined, id)
    expect(sent(retry.plan)).toEqual([
      { type: 'fetchWordContext', language: 'en' },
    ])
  })
})

describe('the blank-gloss fallback asks in the sentence request language', () => {
  it('an en sentence retried under a zh-Hans preference falls back in en', async () => {
    const absorbed = word('cats', {
      explanationLanguage: 'en',
      absorbed: true,
      contextStatus: 'error',
    })
    const store = await seeded([
      sentence({ status: 'error', chineseLanguage: 'en' }, [absorbed]),
    ])
    const retry = await store.retrySentence(TAB, SENTENCE_ID)
    expect(sent(retry.plan)).toEqual([
      { type: 'translateSentenceWithWords', language: 'en' },
    ])
    const combined = retry.plan[0] as CombinedPlan
    const applied = await store.applySentenceWithWords(TAB, combined, {
      success: true,
      chinese: 'cats are great',
      words: [{ word: 'cats', chinese: '', why: '' }],
      explanationLanguage: 'en',
    })
    expect(sent(applied.plan)).toEqual([
      { type: 'fetchContextTranslation', language: 'en' },
    ])
  })
})

describe('claimSentenceEvent resolves the sentence language once', () => {
  it('leaves a top-level word of another language top-level', async () => {
    const enWord = topWord('cats', { explanationLanguage: 'en' })
    const store = await seeded([
      enWord,
      sentence({ id: ZH_ID, chineseLanguage: 'zh-Hans' }),
    ])
    const result = await store.claimSentenceEvent(
      TAB,
      { eventId: 'e1', sentence: SENTENCE, word: '' },
      asking('zh-Hans')
    )
    expect(result.plan).toEqual([])
    const still = result.state.entries.find(e => e.kind === 'word') as WordEntry
    expect(still.explanationLanguage).toBe('en')
    expect(still.dictionaryChinese).toBe('def of cats')
    expect(findSentence(result.state.entries, ZH_ID)!.words).toEqual([])
  })

  it('absorbs a top-level word into a sentence with no stored language as zh-Hans', async () => {
    const store = await seeded([
      topWord('cats'),
      sentence({ chineseLanguage: undefined }),
    ])
    const result = await store.claimSentenceEvent(
      TAB,
      { eventId: 'e1', sentence: SENTENCE, word: '' },
      asking('en')
    )
    const nested = findSentence(result.state.entries, SENTENCE_ID)!.words
    expect(nested.map(w => w.word)).toEqual(['cats'])
    expect(sent(result.plan)).toEqual([
      { type: 'fetchContextTranslation', language: 'zh-Hans' },
    ])
  })

  it('reuses a loaded nested anchor of a zh-Hans sentence resent under en', async () => {
    const anchor = word('cats', { explanationLanguage: 'zh-Hans' })
    const store = await seeded([
      sentence(
        { id: ZH_ID, chineseLanguage: 'zh-Hans', clickedWord: 'cats' },
        [anchor]
      ),
    ])
    const result = await store.claimSentenceEvent(
      TAB,
      { eventId: 'e1', sentence: SENTENCE, word: 'cats' },
      asking('zh-Hans')
    )
    expect(result.plan).toEqual([])
    expect(findSentence(result.state.entries, ZH_ID)!.words).toHaveLength(
      1
    )
  })

  it('creates a missing anchor of a zh-Hans sentence in zh-Hans', async () => {
    const store = await seeded([sentence({ id: ZH_ID, chineseLanguage: 'zh-Hans' })])
    const result = await store.claimSentenceEvent(
      TAB,
      { eventId: 'e1', sentence: SENTENCE, word: 'cats' },
      asking('zh-Hans')
    )
    expect(sent(result.plan)).toEqual([
      { type: 'fetchWordContext', language: 'zh-Hans' },
    ])
    const created = findCard(result.state.entries, ZH_ID, 'cats')
    expect(created?.explanationLanguage).toBe('zh-Hans')
  })
})

describe('a phrase claim is one card per phrase, sentence and language', () => {
  const PHRASE = 'a piece of cake'
  const KEY = topLevelPhraseCardKey(PHRASE, SENTENCE)
  const claim = (
    store: Awaited<ReturnType<typeof seeded>>,
    eventId: string,
    explanationLanguage?: ExplanationLanguage
  ) =>
    store.claimSentenceEvent(
      TAB,
      {
        eventId,
        sentence: SENTENCE,
        word: '',
        phrase: PHRASE,
        ...(explanationLanguage ? { explanationLanguage } : {}),
      },
      asking('en')
    )

  it('creates a zh-Hans card and requests zh-Hans', async () => {
    const store = await seeded([])
    const result = await claim(store, 'e1', 'zh-Hans')
    expect(
      findCard(result.state.entries, undefined, wordCardId(KEY, 'zh-Hans'))
        ?.explanationLanguage
    ).toBe('zh-Hans')
    expect(sent(result.plan)).toEqual([
      { type: 'fetchContextTranslation', language: 'zh-Hans' },
    ])
  })

  it('keeps one card per language and reuses a repeat in the same language', async () => {
    const store = await seeded([])
    await claim(store, 'e1', 'en')
    const second = await claim(store, 'e2', 'zh-Hans')
    expect(sent(second.plan)).toEqual([
      { type: 'fetchContextTranslation', language: 'zh-Hans' },
    ])
    expect(second.state.entries).toHaveLength(2)
    const again = await claim(store, 'e3', 'en')
    expect(again.plan).toEqual([])
    expect(again.state.entries).toHaveLength(2)
  })

  it('sends no language when the event carries none', async () => {
    const store = await seeded([])
    const result = await claim(store, 'e1')
    expect(result.plan).toHaveLength(1)
    expect('explanationLanguage' in result.plan[0]).toBe(false)
  })
})
