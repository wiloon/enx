import {
  createPanelHistoryStore,
  emptyPanelHistory,
  panelHistoryKey,
  patchSentenceReply,
  type PlannedRequest,
} from '@/lib/panelHistoryStore'
import {
  findSentence,
  patchSentence,
  sentenceCardId,
  type PanelEntry,
  type SentenceEntry,
} from '@/lib/panelHistory'
import { createFakePanelHistoryDeps } from '@/test/fakePanelHistoryDeps'
import { sentenceSource } from '@/test/sentenceSource'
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
    const fail = () =>
      store.patchEntries(7, entries =>
        patchSentence(entries, ZH_ID, { status: 'error' })
      )
    await fail()
    const again = await claim(store, 'zh-Hans')
    expect(requestOf(again.plan)).toMatchObject({
      sentenceId: ZH_ID,
      explanationLanguage: 'zh-Hans',
    })
    await fail()
    const retried = await store.retrySentence(7, ZH_ID)
    expect(requestOf(retried.plan)).toMatchObject({
      explanationLanguage: 'zh-Hans',
    })
  })

  it('a claim with no language files the card under the assumed language but leaves the request to the saved preference', async () => {
    const { store } = setup()
    const result = await claim(store, undefined, 'zh-Hans')
    expect(findSentence(result.state.entries, ZH_ID)).toBeDefined()
    expect(requestOf(result.plan)).not.toHaveProperty('explanationLanguage')
  })

  describe('a card stored with the bare id', () => {
    it('is reused by a claim in its own chineseLanguage, not the assumed one', async () => {
      const { deps, store } = setup()
      seedLegacy(deps, legacyCard('zh-Hans'))
      const result = await claim(store, 'zh-Hans', 'en')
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

it('orders distinct normalized claims without allocating new request tokens', async () => {
  const { deps, store } = setup()
  const source = sentenceSource(SENTENCE)
  const event = {
    eventId: 'first',
    sentence: SENTENCE,
    word: '',
    source,
    explanationLanguage: 'en' as const,
  }
  const first = await store.claimSentenceEvent(7, event)
  const token = first.state.nextToken
  await store.patchEntries(7, entries =>
    patchSentence(entries, EN_ID, { status: 'loaded' })
  )
  const secondStore = createPanelHistoryStore(deps)
  const next = {
    ...event,
    eventId: 'second',
    sentence: '  cats   ARE great. ',
    source: { ...sentenceSource(SENTENCE, 40), owner: 'user-b' },
  }
  const second = await secondStore.claimSentenceEvent(7, next)
  expect(second.plan).toEqual([])
  expect(second.state.nextToken).toBe(token)
  expect(second.state.entries).toHaveLength(1)
  expect(findSentence(second.state.entries, EN_ID)).toMatchObject({
    source: next.source,
    sourceClaimOrder: 2,
  })
  const duplicate = await store.claimSentenceEvent(7, { ...next, source })
  expect(duplicate.state).toEqual(second.state)
  const unavailable = await store.claimSentenceEvent(7, {
    ...next,
    eventId: 'third',
    source: undefined,
  })
  expect(findSentence(unavailable.state.entries, EN_ID)).toMatchObject({
    source: undefined,
    sourceClaimOrder: 3,
  })
})

it.each([
  ['plain', false, false],
  ['plain', true, false],
  ['plain', false, true],
  ['combined', false, false],
  ['combined', true, false],
  ['combined', false, true],
] as const)(
  '%s rekey retains newest source (responding newest: %s, unavailable: %s)',
  async (kind, respondingNewest, unavailable) => {
    const { store } = setup()
    const older = sentenceSource(SENTENCE)
    const newer = unavailable
      ? undefined
      : { ...sentenceSource(SENTENCE, 50), owner: 'user-b' }
    const send = async (
      language: ExplanationLanguage,
      source: typeof newer
    ) => {
      if (kind === 'combined' && language === 'zh-Hans')
        await lookup(store, 'great', language)
      return store.claimSentenceEvent(7, {
        eventId: language,
        sentence: SENTENCE,
        word: '',
        explanationLanguage: language,
        source,
      })
    }
    if (respondingNewest) await send('en', older)
    const responding = await send('zh-Hans', respondingNewest ? newer : older)
    if (!respondingNewest) await send('en', newer)
    const request = requestOf(responding.plan)!
    expect(request.type).toBe(kind === 'combined' ? 'translateSentenceWithWords' : 'translateSentence')
    if (request.type === 'translateSentenceWithWords') {
      await store.applySentenceWithWords(7, request, {
        success: true,
        chinese: 'English',
        explanationLanguage: 'en',
        words: [],
      })
    } else if (request.type === 'translateSentence') {
      await store.patchEntries(7, entries =>
        patchSentenceReply(entries, request.sentenceId, request.token, {
          chineseLanguage: 'en',
          status: 'loaded',
        })
      )
    }
    const { entries } = await store.read(7)
    expect(entries).toHaveLength(1)
    expect(findSentence(entries, EN_ID)?.source).toEqual(newer)
    expect(findSentence(entries, EN_ID)?.sourceClaimOrder).toBe(2)
  }
)

it('initializes claim order from stored cards and retains it through Clear and Undo', async () => {
  const { deps, store } = setup()
  const source = sentenceSource(SENTENCE)
  seedLegacy(deps, { ...legacyCard('en'), source, sourceClaimOrder: 40 })
  const event = {
    eventId: 'new',
    sentence: SENTENCE,
    word: '',
    source,
    explanationLanguage: 'en' as const,
  }
  const claimed = await store.claimSentenceEvent(7, event)
  expect(claimed.plan).toEqual([])
  expect(claimed.state.entries[0]).toMatchObject({
    source,
    sourceClaimOrder: 41,
  })
  await store.clear(7)
  const undo = await store.undo(7)
  expect(undo.state.entries[0]).toMatchObject({ source, sourceClaimOrder: 41 })
  await store.clear(7)
  const next = await store.claimSentenceEvent(7, {
    ...event,
    eventId: 'after-clear',
  })
  expect(next.state.entries[0]).toMatchObject({ source, sourceClaimOrder: 42 })
  expect(next.state.cleared).toBeNull()
})

it('keeps the initialized high-water mark after an ordered card is permanently removed', async () => {
  let now = 1000
  const deps = createFakePanelHistoryDeps({ now: () => now })
  const store = createPanelHistoryStore(deps)
  seedLegacy(deps, { ...legacyCard('en'), sourceClaimOrder: 40 })
  await store.clear(7)
  now += 6000
  await store.sweep(7)
  const result = await store.claimSentenceEvent(7, {
    eventId: 'next',
    sentence: SENTENCE,
    word: '',
    explanationLanguage: 'en',
  })
  expect(result.state.entries[0]).toMatchObject({ sourceClaimOrder: 41 })
})

it('a retry and late reply preserve the latest source while Clear is open', async () => {
  const { store } = setup()
  const source = sentenceSource(SENTENCE)
  const first = await store.claimSentenceEvent(7, {
    eventId: 'initial',
    sentence: SENTENCE,
    word: '',
    source,
    explanationLanguage: 'en',
  })
  const oldToken = first.state.nextToken
  await store.patchEntries(7, entries =>
    patchSentence(entries, EN_ID, { status: 'error' })
  )
  const retry = await store.retrySentence(7, EN_ID)
  expect(requestOf(retry.plan)).toMatchObject({
    type: 'translateSentence',
    token: oldToken + 1,
  })
  await store.clear(7)
  await store.patchEntries(7, entries =>
    patchSentenceReply(entries, EN_ID, oldToken, {
      status: 'loaded',
      chinese: 'stale',
    })
  )
  await store.patchEntries(7, entries =>
    patchSentenceReply(entries, EN_ID, oldToken + 1, {
      status: 'loaded',
      chinese: 'fresh',
    })
  )
  const undo = await store.undo(7)
  expect(findSentence(undo.state.entries, EN_ID)).toMatchObject({
    source,
    sourceClaimOrder: 1,
    chinese: 'fresh',
  })
})

it.each([false, true])(
  'legacy responding card merges with ordered target: %s',
  async ordered => {
    const { deps, store } = setup()
    const responding = {
      ...legacyCard('zh-Hans'),
      id: ZH_ID,
      token: 1,
      source: { ...sentenceSource(SENTENCE), owner: undefined },
    }
    const target = {
      ...legacyCard('en'),
      id: EN_ID,
      source: sentenceSource(SENTENCE, 50),
      ...(ordered ? { sourceClaimOrder: 5 } : {}),
    }
    deps.bag[panelHistoryKey(7)] = {
      ...emptyPanelHistory(),
      entries: [responding, target],
      nextToken: 1,
    }
    await store.patchEntries(7, entries =>
      patchSentenceReply(entries, ZH_ID, 1, {
        chineseLanguage: 'en',
        status: 'loaded',
      })
    )
    const { entries } = await store.read(7)
    expect(entries).toHaveLength(1)
    expect(findSentence(entries, EN_ID)?.source).toEqual(
      ordered ? target.source : responding.source
    )
  }
)
