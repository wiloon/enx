import {
  createPanelHistoryStore,
  emptyPanelHistory,
  panelHistoryKey,
  type PlannedRequest,
} from '@/lib/panelHistoryStore'
import {
  findSentence,
  sentenceCardId,
  type PanelEntry,
  type SentenceEntry,
} from '@/lib/panelHistory'
import { createFakePanelHistoryDeps } from '@/test/fakePanelHistoryDeps'
import type { ExplanationLanguage } from '@/lib/assumedExplanationLanguage'

const SENTENCE = 'Cats are great.'
const BARE_ID = sentenceCardId(SENTENCE)
const ZH_ID = sentenceCardId(SENTENCE, 'zh-Hans')
const EN_ID = sentenceCardId(SENTENCE, 'en')

const setup = () => {
  const deps = createFakePanelHistoryDeps({ now: () => 1_000 })
  return { deps, store: createPanelHistoryStore(deps) }
}
type Store = ReturnType<typeof setup>['store']

const lookup = (store: Store, word: string, language: ExplanationLanguage) =>
  store.claimPageWordEvent(7, {
    eventId: `lookup-${word}-${language}`,
    word,
    ecp: {
      English: word,
      Pronunciation: '',
      LoadCount: 1,
      Chinese: `${word}-dict`,
      ExplanationLanguage: language,
    } as never,
  })

let counter = 0
const claim = (
  store: Store,
  explanationLanguage?: ExplanationLanguage,
  assumed: ExplanationLanguage = 'en'
) =>
  store.claimSentenceEvent(
    7,
    {
      eventId: `s-${counter++}`,
      sentence: SENTENCE,
      word: 'great',
      ...(explanationLanguage ? { explanationLanguage } : {}),
    },
    async () => assumed
  )

const legacyCard = (chineseLanguage?: ExplanationLanguage): SentenceEntry => ({
  kind: 'sentence',
  id: BARE_ID,
  sentence: SENTENCE,
  clickedWord: '',
  status: 'loaded',
  chinese: '旧',
  ...(chineseLanguage ? { chineseLanguage } : {}),
  errorMessage: '',
  words: [],
})

const seedLegacy = (deps: ReturnType<typeof setup>['deps'], card: PanelEntry) => {
  deps.bag[panelHistoryKey(7)] = { ...emptyPanelHistory(), entries: [card] }
}

const requestOf = (plan: PlannedRequest[]) =>
  plan.find(
    p => p.type === 'translateSentence' || p.type === 'translateSentenceWithWords'
  )

describe('sentence cards per explanation language (ADR-146 Decision 3)', () => {
  it('a zh-Hans claim absorbs only the zh-Hans word cards and asks in zh-Hans', async () => {
    const { store } = setup()
    await lookup(store, 'cats', 'en')
    await lookup(store, 'great', 'zh-Hans')

    const result = await claim(store, 'zh-Hans')

    const card = findSentence(result.state.entries, ZH_ID)!
    expect(card.chineseLanguage).toBe('zh-Hans')
    expect(card.words.map(w => w.key)).toEqual(['great'])
    expect(
      result.state.entries.filter(e => e.kind === 'word').map(e => e.kind === 'word' && e.key)
    ).toEqual(['cats'])
    expect(requestOf(result.plan)).toMatchObject({
      sentenceId: ZH_ID,
      explanationLanguage: 'zh-Hans',
    })
  })

  it('a claim in the other language adds a card and keeps the first', async () => {
    const { store } = setup()
    await claim(store, 'zh-Hans')

    const result = await claim(store, 'en')

    expect(findSentence(result.state.entries, ZH_ID)).toBeDefined()
    expect(findSentence(result.state.entries, EN_ID)).toMatchObject({
      chineseLanguage: 'en',
    })
    expect(requestOf(result.plan)).toMatchObject({
      sentenceId: EN_ID,
      explanationLanguage: 'en',
    })
  })

  it('a repeat claim in the same language reuses that card', async () => {
    const { store } = setup()
    await claim(store, 'zh-Hans')
    const again = await claim(store, 'zh-Hans')
    expect(again.state.entries.filter(e => e.kind === 'sentence')).toHaveLength(1)
    expect(requestOf(again.plan)).toBeUndefined()
  })

  it('an errored card is retried in its own language', async () => {
    const { store } = setup()
    await claim(store, 'zh-Hans')
    await store.patchEntries(7, entries =>
      entries.map(e => (e.kind === 'sentence' ? { ...e, status: 'error' as const } : e))
    )
    const again = await claim(store, 'zh-Hans')
    expect(requestOf(again.plan)).toMatchObject({
      sentenceId: ZH_ID,
      explanationLanguage: 'zh-Hans',
    })
    const retried = await (async () => {
      await store.patchEntries(7, entries =>
        entries.map(e => (e.kind === 'sentence' ? { ...e, status: 'error' as const } : e))
      )
      return store.retrySentence(7, ZH_ID)
    })()
    expect(requestOf(retried.plan)).toMatchObject({
      explanationLanguage: 'zh-Hans',
    })
  })

  it('a claim with no language uses the assumed preference', async () => {
    const { store } = setup()
    const result = await claim(store, undefined, 'en')
    expect(findSentence(result.state.entries, EN_ID)).toBeDefined()
    expect(requestOf(result.plan)).toMatchObject({ explanationLanguage: 'en' })
  })

  describe('a card stored with the bare id', () => {
    it('is reused by a claim in its own chineseLanguage', async () => {
      const { deps, store } = setup()
      seedLegacy(deps, legacyCard('en'))
      const result = await claim(store, 'en')
      expect(result.state.entries).toHaveLength(1)
      expect(result.state.entries[0]).toMatchObject({ id: BARE_ID })
      expect(requestOf(result.plan)).toBeUndefined()
    })

    it('stays when a claim in another language adds a card', async () => {
      const { deps, store } = setup()
      seedLegacy(deps, legacyCard('en'))
      const result = await claim(store, 'zh-Hans', 'en')
      expect(findSentence(result.state.entries, BARE_ID)).toMatchObject({
        chinese: '旧',
      })
      expect(findSentence(result.state.entries, ZH_ID)).toBeDefined()
      expect(requestOf(result.plan)).toBeDefined()
    })

    it('with no chineseLanguage belongs to the assumed preference only', async () => {
      const { deps, store } = setup()
      seedLegacy(deps, legacyCard())
      const other = await claim(store, 'zh-Hans', 'en')
      expect(findSentence(other.state.entries, ZH_ID)).toBeDefined()

      const { deps: deps2, store: store2 } = setup()
      seedLegacy(deps2, legacyCard())
      const same = await claim(store2, undefined, 'en')
      expect(same.state.entries).toHaveLength(1)
      expect(requestOf(same.plan)).toBeUndefined()
    })
  })
})
