import { createStore } from 'jotai'
import {
  handleLookupMiss,
  resetAiLookup,
  runAiLookup,
  type AiLookupDeps,
} from '@/lib/aiLookupFlow'
import {
  acknowledgeAiNotice,
  lookupWithAi,
  shouldShowAiNotice,
} from '@/lib/aiLookup'
import {
  aiLookupAtom,
  aiNoticeAtom,
  currentWordAtom,
  sessionUnverifiedAtom,
  signedOutAtom,
} from '@/store/atoms'
import type { WordData } from '@/types'

jest.mock('@/lib/aiLookup', () => ({
  lookupWithAi: jest.fn(),
  shouldShowAiNotice: jest.fn(),
  acknowledgeAiNotice: jest.fn(),
}))

const lookup = lookupWithAi as jest.Mock
const shouldShow = shouldShowAiNotice as jest.Mock
const acknowledge = acknowledgeAiNotice as jest.Mock

const miss = (fallback?: { CanUse: boolean; Auto: boolean }): WordData => ({
  Key: 'rizzler',
  English: 'rizzler',
  Pronunciation: '',
  Chinese: '',
  LoadCount: 0,
  Known: false,
  WordType: 0,
  ...(fallback ? { AIFallback: fallback } : {}),
})

const defined: WordData = {
  ...miss(),
  Id: 'w1',
  Chinese: 'n. 很有魅力的人',
  Origin: 'ai',
} as WordData

// Resolves once everything the flow started has settled.
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

function setup(overrides: Partial<AiLookupDeps> = {}) {
  const store = createStore()
  store.set(currentWordAtom, miss())
  const deps = {
    store,
    isCurrent: jest.fn(() => true),
    onDefined: jest.fn(),
    recordLookup: jest.fn(),
    ...overrides,
  } satisfies AiLookupDeps
  return { store, deps }
}

beforeEach(() => {
  jest.resetAllMocks()
  shouldShow.mockResolvedValue(false)
  acknowledge.mockResolvedValue(undefined)
})

describe('handleLookupMiss', () => {
  it('starts the AI lookup by itself when the server says Auto', async () => {
    lookup.mockResolvedValue({ kind: 'found', word: defined })
    const { store, deps } = setup()

    handleLookupMiss(miss({ CanUse: true, Auto: true }), deps)
    expect(store.get(aiLookupAtom)).toEqual({ status: 'loading' })
    await settle()

    expect(lookup).toHaveBeenCalledWith('rizzler', undefined)
    expect(store.get(aiLookupAtom)).toEqual({ status: 'found' })
  })

  it.each([
    [true, { status: 'offer', canUse: true }],
    // The user can't use AI yet: the button leads to billing instead.
    [false, { status: 'offer', canUse: false }],
  ])(
    'offers a button, and runs nothing, when Auto is off (CanUse %s)',
    (canUse, expected) => {
      const { store, deps } = setup()

      handleLookupMiss(miss({ CanUse: canUse, Auto: false }), deps)

      expect(store.get(aiLookupAtom)).toEqual(expected)
      expect(lookup).not.toHaveBeenCalled()
    }
  )

  it('does nothing for a server that does not mention AI', () => {
    const { store, deps } = setup()

    handleLookupMiss(miss(), deps)

    expect(store.get(aiLookupAtom)).toEqual({ status: 'idle' })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('does nothing for a word that was found, whatever the fallback says', () => {
    const { store, deps } = setup()

    handleLookupMiss(
      { ...miss({ CanUse: true, Auto: true }), Chinese: 'v. 跑' },
      deps
    )

    expect(store.get(aiLookupAtom)).toEqual({ status: 'idle' })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('starts Auto for an English miss with no Chinese', async () => {
    lookup.mockResolvedValue({ kind: 'found', word: defined })
    const { store, deps } = setup()

    handleLookupMiss(
      {
        ...miss({ CanUse: true, Auto: true }),
        ExplanationLanguage: 'en',
      },
      deps
    )
    await settle()

    expect(lookup).toHaveBeenCalledWith('rizzler', undefined)
    expect(store.get(aiLookupAtom)).toEqual({ status: 'found' })
  })

  it('does nothing for an English definition that already has senses', () => {
    const { store, deps } = setup()

    handleLookupMiss(
      {
        ...miss({ CanUse: true, Auto: true }),
        ExplanationLanguage: 'en',
        Origin: 'ai',
        Senses: [{ pos: 'noun', gloss: 'A stylish person.' }],
      },
      deps
    )

    expect(store.get(aiLookupAtom)).toEqual({ status: 'idle' })
    expect(lookup).not.toHaveBeenCalled()
  })
})

describe('runAiLookup', () => {
  it('puts the definition in the popup and hands it to the content script', async () => {
    lookup.mockResolvedValue({ kind: 'found', word: defined })
    const { store, deps } = setup()

    await runAiLookup('rizzler', { auto: false }, deps)

    expect(store.get(currentWordAtom)).toMatchObject({
      Chinese: 'n. 很有魅力的人',
      Origin: 'ai',
    })
    expect(store.get(aiLookupAtom)).toEqual({ status: 'found' })
    expect(deps.onDefined).toHaveBeenCalledWith(
      expect.objectContaining({ Chinese: 'n. 很有魅力的人', Origin: 'ai' })
    )
  })

  // ADR-059 Decision 3: the AI lookup is a click-to-lookup like any other,
  // counted by the client's one POST, shown one lookup on at once.
  it('records the lookup of a stored definition once and shows it counted', async () => {
    lookup.mockResolvedValue({ kind: 'found', word: defined })
    const { store, deps } = setup()

    await runAiLookup('rizzler', { auto: false }, deps)

    expect(deps.recordLookup).toHaveBeenCalledTimes(1)
    expect(deps.recordLookup).toHaveBeenCalledWith('w1')
    expect(store.get(currentWordAtom)).toMatchObject({ LoadCount: 1 })
    expect(deps.onDefined).toHaveBeenCalledWith(
      expect.objectContaining({ LoadCount: 1, Known: false })
    )
  })

  it('records nothing for a definition that was not stored', async () => {
    lookup.mockResolvedValue({
      kind: 'found',
      word: { ...defined, Id: undefined },
    })
    const { deps } = setup()

    await runAiLookup('rizzler', { auto: false }, deps)

    expect(deps.recordLookup).not.toHaveBeenCalled()
  })

  it('records nothing once the popup has moved on to another word', async () => {
    lookup.mockResolvedValue({ kind: 'found', word: defined })
    const { deps } = setup({ isCurrent: jest.fn(() => false) })

    await runAiLookup('rizzler', { auto: false }, deps)

    expect(deps.recordLookup).not.toHaveBeenCalled()
  })

  it('shows "loading" while the request is out', async () => {
    let finish: (v: unknown) => void = () => {}
    lookup.mockReturnValue(new Promise(resolve => (finish = resolve)))
    const { store, deps } = setup()

    const running = runAiLookup('rizzler', { auto: true }, deps)
    expect(store.get(aiLookupAtom)).toEqual({ status: 'loading' })

    finish({ kind: 'none' })
    await running
    expect(store.get(aiLookupAtom)).toEqual({ status: 'none' })
  })

  it.each([
    ['credit'],
    ['rate-limited'],
    ['not-entitled'],
    ['unavailable'],
  ] as const)('shows a %s error', async reason => {
    lookup.mockResolvedValue({ kind: 'error', reason })
    const { store, deps } = setup()

    await runAiLookup('rizzler', { auto: false }, deps)

    expect(store.get(aiLookupAtom)).toEqual({ status: 'error', reason })
    expect(deps.onDefined).not.toHaveBeenCalled()
  })

  it("passes the server's message on with the error", async () => {
    lookup.mockResolvedValue({
      kind: 'error',
      reason: 'rate-limited',
      message: "You've reached today's trial limit.",
    })
    const { store, deps } = setup()

    await runAiLookup('rizzler', { auto: false }, deps)

    expect(store.get(aiLookupAtom)).toEqual({
      status: 'error',
      reason: 'rate-limited',
      message: "You've reached today's trial limit.",
    })
  })

  it('turns the open popup into the signed-out state when the session expired', async () => {
    lookup.mockResolvedValue({ kind: 'session-expired' })
    const { store, deps } = setup()

    await runAiLookup('rizzler', { auto: false }, deps)

    expect(store.get(signedOutAtom)).toBe(true)
    expect(store.get(currentWordAtom)).toBeNull()
    expect(store.get(aiLookupAtom)).toEqual({ status: 'idle' })
    expect(deps.onDefined).not.toHaveBeenCalled()
  })

  it('shows the unverified notice for the AI lookup when the session is unverified (#686)', async () => {
    lookup.mockResolvedValue({ kind: 'session-unverified' })
    const { store, deps } = setup()

    await runAiLookup('rizzler', { auto: true }, deps)

    expect(store.get(sessionUnverifiedAtom)).toBe('ai-lookup')
    expect(store.get(signedOutAtom)).toBe(false)
    expect(store.get(currentWordAtom)).toEqual(miss())
    expect(store.get(aiLookupAtom)).toEqual({ status: 'idle' })
    expect(deps.onDefined).not.toHaveBeenCalled()
  })

  // The request cannot be cancelled, so the user may have moved on by the
  // time it answers: that answer must not land in a different popup.
  it('ignores an answer that arrives after the popup was replaced', async () => {
    lookup.mockResolvedValue({ kind: 'found', word: defined })
    const { store, deps } = setup({ isCurrent: jest.fn(() => false) })
    store.set(currentWordAtom, { ...miss(), English: 'another' })

    await runAiLookup('rizzler', { auto: true }, deps)

    expect(store.get(currentWordAtom)).toMatchObject({ English: 'another' })
    expect(deps.onDefined).not.toHaveBeenCalled()
    expect(shouldShow).not.toHaveBeenCalled()
  })
})

describe('the one-time notice', () => {
  it('is shown once with the first AI result, and recorded as seen', async () => {
    lookup.mockResolvedValue({ kind: 'found', word: defined })
    shouldShow.mockResolvedValue(true)
    const { store, deps } = setup()

    await runAiLookup('rizzler', { auto: false }, deps)

    expect(store.get(aiNoticeAtom)).toEqual({ show: true, offerStop: false })
    expect(acknowledge).toHaveBeenCalledTimes(1)
  })

  it('offers to stop only when the lookup ran by itself', async () => {
    lookup.mockResolvedValue({ kind: 'found', word: defined })
    shouldShow.mockResolvedValue(true)
    const { store, deps } = setup()

    await runAiLookup('rizzler', { auto: true }, deps)

    expect(store.get(aiNoticeAtom)).toEqual({ show: true, offerStop: true })
  })

  it('is not shown again once it has been seen', async () => {
    lookup.mockResolvedValue({ kind: 'found', word: defined })
    shouldShow.mockResolvedValue(false)
    const { store, deps } = setup()

    await runAiLookup('rizzler', { auto: true }, deps)

    expect(store.get(aiNoticeAtom)).toEqual({ show: false, offerStop: false })
    expect(acknowledge).not.toHaveBeenCalled()
  })

  it.each([
    ['no definition', { kind: 'none' }],
    ['an error', { kind: 'error', reason: 'unavailable' }],
  ])(
    'is not shown for %s: nothing was sent that the user saw an answer to',
    async (_name, outcome) => {
      lookup.mockResolvedValue(outcome)
      shouldShow.mockResolvedValue(true)
      const { store, deps } = setup()

      await runAiLookup('rizzler', { auto: true }, deps)

      expect(store.get(aiNoticeAtom).show).toBe(false)
      expect(acknowledge).not.toHaveBeenCalled()
    }
  )
})

describe('resetAiLookup', () => {
  it('clears what the last popup left behind', () => {
    const { store } = setup()
    store.set(aiLookupAtom, { status: 'found' })
    store.set(aiNoticeAtom, { show: true, offerStop: true })

    resetAiLookup(store)

    expect(store.get(aiLookupAtom)).toEqual({ status: 'idle' })
    expect(store.get(aiNoticeAtom)).toEqual({ show: false, offerStop: false })
  })
})
