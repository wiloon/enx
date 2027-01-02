// The word popover's callback rules (#1455), driven through fake messaging,
// store and page effects. Replies are deferred so a test can replace the
// popover, switch account or switch language before the answer arrives.

import { createStore } from 'jotai'
import { createAccountScope } from '@/lib/accountSession'
import { createVisitLanguage } from '@/lib/explanationLanguage'
import {
  EXTENSION_UPDATED_MESSAGE,
  LOOKUP_FAILED_MESSAGE,
} from '@/lib/extensionContext'
import {
  createWordPopoverCallbacks,
  SENTENCE_PANEL_HINT,
  type WordPopoverEffects,
  type WordPopoverRequest,
} from '@/lib/wordPopoverCallbacks'
import type { AnonymousLookup } from '@/lib/anonymousLookup'
import type { PageSendFailure } from '@/lib/messaging'
import { lookupWithAi, shouldShowAiNotice } from '@/lib/aiLookup'
import {
  aiLookupAtom,
  anonymousNoticeAtom,
  currentWordAtom,
  errorAtom,
  errorNeedsReloadAtom,
  isTranslatingAtom,
  lookupNoticeAtom,
  sentencePanelHintAtom,
  sessionUnverifiedAtom,
} from '@/store/atoms'
import type { BackgroundResponse, WordData } from '@/types'

jest.mock('@/lib/aiLookup', () => ({
  lookupWithAi: jest.fn(),
  shouldShowAiNotice: jest.fn(),
  acknowledgeAiNotice: jest.fn(),
}))

type PopoverReply = BackgroundResponse | AnonymousLookup | PageSendFailure
type Pending = {
  message: WordPopoverRequest
  reply: (response: PopoverReply) => void
}

const dog = (extra: Partial<WordData> = {}): WordData => ({
  Id: 'w-dog',
  Key: 'dog',
  English: 'dog',
  Chinese: '狗',
  Pronunciation: '',
  LoadCount: undefined,
  Known: undefined,
  WordType: 0,
  ...extra,
})

const UNVERIFIED: BackgroundResponse = {
  success: false,
  sessionUnverified: true,
  error: 'unverified',
}

const harness = (overrides: Partial<WordPopoverEffects> = {}) => {
  const store = createStore()
  const account = createAccountScope()
  const visitLanguage = createVisitLanguage()
  const overlay = { current: true }
  const pending: Pending[] = []
  const sent: WordPopoverRequest[] = []
  const wordCache: Record<string, WordData> = {}
  const changed: string[] = []
  const stamps: number[] = []
  const hidden: string[] = []
  const closed: number[] = []
  const send = jest.fn(
    (message: WordPopoverRequest) =>
      new Promise<PopoverReply>(resolve => {
        sent.push(message)
        pending.push({ message, reply: resolve })
      })
  )
  const fx: WordPopoverEffects = {
    store,
    isCurrentOverlay: () => overlay.current,
    captureAccount: account.capture,
    send: send as unknown as WordPopoverEffects['send'],
    wordCache,
    wordChanged: w => changed.push(w),
    recordLookup: wordId => void send({ type: 'recordWordLookup', wordId }),
    access: () => 'signed-in',
    hidePopover: () => hidden.push('hide'),
    closeOverlay: () => closed.push(1),
    sentenceContext: () => null,
    sentenceSource: () => undefined,
    highlightSentence: () => {},
    stampLookedUp: () => stamps.push(1),
    visitLanguage,
    ...overrides,
  }
  const callbacks = createWordPopoverCallbacks('dog', fx)
  // Another popover on the same page, sharing the visit language.
  const reopen = () => createWordPopoverCallbacks('dog', fx)
  const reply = (
    type: WordPopoverRequest['type'],
    response: PopoverReply,
    nth = 0
  ) => {
    const matches = pending.filter(p => p.message.type === type)
    matches[nth].reply(response)
  }
  const types = () => sent.map(m => m.type)
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  return {
    store,
    account,
    overlay,
    sent,
    wordCache,
    changed,
    stamps,
    hidden,
    closed,
    callbacks,
    reopen,
    visitLanguage,
    reply,
    types,
    flush,
  }
}

// A dictionary miss the AI fallback answers, automatically or on request.
const aiMiss = (auto: boolean) =>
  dog({ Chinese: '', Id: undefined, AIFallback: { CanUse: true, Auto: auto } })

const found = (word: WordData): BackgroundResponse => ({
  success: true,
  ecp: word,
})

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  ;(shouldShowAiNotice as jest.Mock).mockResolvedValue(false)
})

afterEach(() => {
  jest.restoreAllMocks()
  ;(lookupWithAi as jest.Mock).mockReset()
})

describe('Know It', () => {
  it('updates the cache, highlights and hides before the reply, and keeps the change when the reply fails', async () => {
    const h = harness()
    h.wordCache.dog = dog({ LoadCount: 3 })

    const done = h.callbacks.markKnown('dog')

    expect(h.wordCache.dog).toMatchObject({ Known: true, LoadCount: 3 })
    expect(h.changed).toEqual(['dog'])
    expect(h.hidden).toEqual(['hide'])
    expect(h.sent).toEqual([{ type: 'markKnown', word: 'dog' }])

    h.reply('markKnown', { success: false, error: 'nope' })
    await done
    expect(h.wordCache.dog.Known).toBe(true)
    expect(h.changed).toEqual(['dog'])
  })
})

describe('Translate sentence', () => {
  const withSentence = {
    sentenceContext: () => ({
      sentence: 'The dog barks.',
      range: null,
    }),
  }

  it('shows Sign in and sends nothing for an anonymous reader', async () => {
    const h = harness({ access: () => 'anonymous' })
    await h.callbacks.openSentencePanel()
    expect(h.sent).toEqual([])
    expect(h.store.get(anonymousNoticeAtom)).toMatch(/Sign in/)
  })

  it('sends the page’s visit language, and none before a switch', async () => {
    const h = harness(withSentence)
    void h.callbacks.openSentencePanel()
    expect(h.sent[0]).not.toHaveProperty('explanationLanguage')

    h.visitLanguage.set('zh-Hans')
    void h.callbacks.openSentencePanel()
    expect(h.sent[1]).toMatchObject({ explanationLanguage: 'zh-Hans' })
  })

  it('closes only when the panel opened, otherwise shows the hint', async () => {
    const h = harness(withSentence)
    const done = h.callbacks.openSentencePanel()
    expect(h.sent[0]).toMatchObject({
      type: 'openSentencePanel',
      word: 'dog',
      sentence: 'The dog barks.',
    })
    h.reply('openSentencePanel', { success: true, panelOpened: false })
    await done
    expect(h.closed).toEqual([])
    expect(h.store.get(sentencePanelHintAtom)).toMatch(/toolbar icon/)

    const again = h.callbacks.openSentencePanel()
    h.reply('openSentencePanel', { success: true, panelOpened: true }, 1)
    await again
    expect(h.closed).toEqual([1])
  })

  it('falls back to the word when there is no sentence', async () => {
    const h = harness()
    void h.callbacks.openSentencePanel()
    expect(h.sent[0]).toMatchObject({ sentence: 'dog' })
  })

  it('neither closes nor sets the hint when the account changed before the reply', async () => {
    const h = harness(withSentence)
    const done = h.callbacks.openSentencePanel()
    h.account.clear()
    h.reply('openSentencePanel', { success: true, panelOpened: true })
    await done
    expect(h.closed).toEqual([])

    const second = h.callbacks.openSentencePanel()
    h.reply('openSentencePanel', { success: true, panelOpened: false }, 1)
    await second
    expect(h.store.get(sentencePanelHintAtom)).toBeNull()
  })
})

describe('signed-in word click', () => {
  it('shows the definition, then the count, and records once', async () => {
    const h = harness()
    const done = h.callbacks.lookUp()
    h.reply('getOneWord', found(dog()))
    await h.flush()
    expect(h.store.get(currentWordAtom)).toMatchObject({ Chinese: '狗' })
    expect(h.stamps).toEqual([1])
    expect(h.types()).toEqual(['getOneWord', 'recordWordLookup'])

    h.reply('recordWordLookup', { success: true, queryCount: 4, known: false })
    await done
    expect(h.store.get(currentWordAtom)).toMatchObject({ LoadCount: 4 })
    expect(h.wordCache.dog).toMatchObject({ LoadCount: 4 })
    expect(h.types()).toContain('recordPageWordLookup')
  })

  it('counts a replaced popover into the cache and Side Panel without touching its definition', async () => {
    const h = harness()
    const done = h.callbacks.lookUp()
    h.reply('getOneWord', found(dog()))
    await h.flush()
    h.overlay.current = false
    h.store.set(currentWordAtom, dog({ Chinese: '新词' }))

    h.reply('recordWordLookup', { success: true, queryCount: 2, known: false })
    await done

    expect(h.store.get(currentWordAtom)).toMatchObject({ Chinese: '新词' })
    expect(h.wordCache.dog).toMatchObject({ LoadCount: 2 })
    expect(h.sent.at(-1)).toMatchObject({
      type: 'recordPageWordLookup',
      word: 'dog',
    })
  })

  it('sends no record request when the account changed before the read finished', async () => {
    const h = harness()
    const done = h.callbacks.lookUp()
    h.account.clear()
    h.reply('getOneWord', found(dog()))
    await done
    expect(h.types()).toEqual(['getOneWord'])
    expect(h.wordCache.dog).toBeUndefined()
  })

  it('drops the count when the account changes during the language refresh', async () => {
    const h = harness()
    const done = h.callbacks.lookUp()
    h.reply('getOneWord', found(dog({ ExplanationLanguage: 'zh-Hans' })))
    await h.flush()
    h.reply('recordWordLookup', {
      success: true,
      queryCount: 5,
      known: false,
      explanationLanguage: 'en',
    })
    await h.flush()
    // The refresh is the second getOneWord.
    h.account.clear()
    h.reply('getOneWord', found(dog({ ExplanationLanguage: 'en' })), 1)
    await done

    expect(h.wordCache.dog).toBeUndefined()
    expect(h.changed).toEqual([])
    expect(h.types()).not.toContain('recordPageWordLookup')
    expect(h.store.get(currentWordAtom)).not.toMatchObject({ LoadCount: 5 })
  })
})

describe('anonymous word click', () => {
  const anonymous = { access: () => 'anonymous' as const }

  it('sends one getAnonymousEntry and counts nothing', async () => {
    const h = harness(anonymous)
    const done = h.callbacks.lookUp()
    h.reply('getAnonymousEntry', {
      outcome: 'found',
      ecp: dog(),
    })
    await done
    expect(h.types()).toEqual(['getAnonymousEntry'])
    expect(h.store.get(currentWordAtom)).toMatchObject({ Chinese: '狗' })
    expect(h.wordCache.dog).toBeUndefined()
    expect(h.stamps).toEqual([1])
  })

  it('leaves a replaced popover and the welcome stamp alone for an old click', async () => {
    const h = harness(anonymous)
    const done = h.callbacks.lookUp()
    h.overlay.current = false
    h.store.set(currentWordAtom, dog({ Chinese: '新词' }))
    h.reply('getAnonymousEntry', {
      outcome: 'found',
      ecp: dog(),
    })
    await done
    expect(h.store.get(currentWordAtom)).toMatchObject({ Chinese: '新词' })
    expect(h.stamps).toEqual([])
  })

  it('falls back to the generic failure message for a page send failure', async () => {
    const h = harness(anonymous)
    const done = h.callbacks.lookUp()
    h.reply('getAnonymousEntry', {
      success: false,
      error: EXTENSION_UPDATED_MESSAGE,
      extensionUpdated: true,
    })
    await done
    expect(h.store.get(errorAtom)).toBe(LOOKUP_FAILED_MESSAGE)
    expect(h.stamps).toEqual([])
  })
})

describe('page send failures', () => {
  it('shows the reload prompt on a signed-in lookup after an extension update', async () => {
    const h = harness()
    const done = h.callbacks.lookUp()
    h.reply('getOneWord', {
      success: false,
      error: EXTENSION_UPDATED_MESSAGE,
      extensionUpdated: true,
    })
    await done
    expect(h.store.get(errorAtom)).toBe(EXTENSION_UPDATED_MESSAGE)
    expect(h.store.get(errorNeedsReloadAtom)).toBe(true)
    expect(h.store.get(isTranslatingAtom)).toBe(false)
  })

  it('shows the sentence-panel hint when openSentencePanel fails to reach the background', async () => {
    const h = harness()
    const done = h.callbacks.openSentencePanel()
    h.reply('openSentencePanel', {
      success: false,
      error: 'No response',
    })
    await done
    expect(h.store.get(sentencePanelHintAtom)).toBe(SENTENCE_PANEL_HINT)
    expect(h.closed).toEqual([])
  })
})

describe('AI word fallback', () => {
  const miss = aiMiss(true)

  it('leaves the current UI and cache alone when the account changed before the AI answer', async () => {
    let answer: (value: unknown) => void = () => {}
    ;(lookupWithAi as jest.Mock).mockReturnValue(
      new Promise(resolve => {
        answer = resolve
      })
    )
    const h = harness()
    const done = h.callbacks.lookUp()
    h.reply('getOneWord', found(miss))
    await h.flush()
    expect(lookupWithAi).toHaveBeenCalledWith('dog', undefined)
    h.account.clear()
    h.store.set(currentWordAtom, dog({ Chinese: '别人' }))
    answer({ kind: 'found', word: dog({ Chinese: 'AI 词' }) })
    await done
    await h.flush()

    expect(h.store.get(currentWordAtom)).toMatchObject({ Chinese: '别人' })
    expect(h.wordCache.dog).toBeUndefined()
    expect(h.types()).not.toContain('recordWordLookup')
    expect(h.types()).not.toContain('recordPageWordLookup')
  })

  it('counts and mirrors a stored AI definition for the current popover', async () => {
    ;(lookupWithAi as jest.Mock).mockResolvedValue({
      kind: 'found',
      word: dog({ Chinese: 'AI 词' }),
    })
    const h = harness()
    const done = h.callbacks.lookUp()
    h.reply('getOneWord', found(miss))
    await done
    await h.flush()
    expect(h.wordCache.dog).toMatchObject({ Chinese: 'AI 词' })
    expect(h.types()).toEqual(
      expect.arrayContaining(['recordWordLookup', 'recordPageWordLookup'])
    )
  })

  it('offers the AI lookup for a manual miss and runs it on request', async () => {
    ;(lookupWithAi as jest.Mock).mockResolvedValue({ kind: 'none' })
    const h = harness()
    const done = h.callbacks.lookUp()
    h.reply('getOneWord', found(aiMiss(false)))
    await done
    expect(h.store.get(aiLookupAtom)).toMatchObject({ status: 'offer' })
    h.callbacks.aiLookup()
    await h.flush()
    expect(lookupWithAi).toHaveBeenCalledTimes(1)
    expect(h.store.get(aiLookupAtom)).toMatchObject({ status: 'none' })
  })
})

describe('visit-language switch (ADR-129)', () => {
  const withState = (h: ReturnType<typeof harness>) => {
    h.store.set(currentWordAtom, dog({ LoadCount: 7, Known: true }))
  }

  it('asks for the chosen language, saves nothing and counts nothing', async () => {
    const h = harness()
    withState(h)
    const done = h.callbacks.explanationLanguageChanged('en')
    expect(h.sent[0]).toEqual({
      type: 'getOneWord',
      word: 'dog',
      explanationLanguage: 'en',
    })
    h.reply('getOneWord', found(dog({ ExplanationLanguage: 'en' })))
    await done
    expect(h.types()).toEqual(['getOneWord', 'recordPageWordLookup'])
  })

  it('opens later popovers in the visit language and counts that click once', async () => {
    const h = harness()
    withState(h)
    const done = h.callbacks.explanationLanguageChanged('en')
    h.reply('getOneWord', found(dog({ ExplanationLanguage: 'en' })))
    await done

    const next = h.reopen()
    h.sent.length = 0
    const click = next.lookUp()
    expect(h.sent).toEqual([
      { type: 'getOneWord', word: 'dog', explanationLanguage: 'en' },
    ])
    h.reply(
      'getOneWord',
      found(dog({ ExplanationLanguage: 'en' })),
      1
    )
    await h.flush()
    h.reply('recordWordLookup', {
      success: true,
      queryCount: 2,
      known: false,
      explanationLanguage: 'zh-Hans',
    })
    await click
    expect(h.types()).toEqual(['getOneWord', 'recordWordLookup', 'recordPageWordLookup'])
    expect(h.store.get(currentWordAtom)).toMatchObject({
      ExplanationLanguage: 'en',
      LoadCount: 2,
    })
  })

  it('opens in the saved preference when no switch happened', () => {
    const h = harness()
    void h.callbacks.lookUp()
    expect(h.sent[0]).toEqual({ type: 'getOneWord', word: 'dog' })
  })

  it('sends the AI word request in the switched language after a miss', async () => {
    ;(lookupWithAi as jest.Mock).mockResolvedValue({ kind: 'none' })
    const h = harness()
    withState(h)
    const done = h.callbacks.explanationLanguageChanged('en')
    h.reply('getOneWord', found(aiMiss(true)))
    await done
    expect(lookupWithAi).toHaveBeenCalledWith('dog', 'en')
  })

  it('sends the manual Ask AI request in the visit language', async () => {
    ;(lookupWithAi as jest.Mock).mockResolvedValue({ kind: 'none' })
    const h = harness()
    h.visitLanguage.set('en')
    h.callbacks.aiLookup()
    await h.flush()
    expect(lookupWithAi).toHaveBeenCalledWith('dog', 'en')
  })

  it('offers the save control to signed-in users only', () => {
    expect(
      harness({ access: () => 'anonymous' }).callbacks.offersSaveControl
    ).toBe(false)
    expect(harness().callbacks.offersSaveControl).toBe(true)
  })

  it('re-reads without counting, keeps LoadCount and Known, and mirrors with reread', async () => {
    const h = harness()
    withState(h)
    const done = h.callbacks.explanationLanguageChanged('en')
    h.reply(
      'getOneWord',
      found(dog({ ExplanationLanguage: 'en', Chinese: 'dog' }))
    )
    await done
    expect(h.store.get(currentWordAtom)).toMatchObject({
      LoadCount: 7,
      Known: true,
      ExplanationLanguage: 'en',
    })
    expect(h.types()).toEqual(['getOneWord', 'recordPageWordLookup'])
    expect(h.sent[1]).toMatchObject({ reread: true })
  })

  it('applies nothing after the popover was replaced', async () => {
    const h = harness()
    withState(h)
    const done = h.callbacks.explanationLanguageChanged('en')
    h.overlay.current = false
    h.store.set(currentWordAtom, dog({ Chinese: '新词' }))
    h.reply('getOneWord', found(dog({ ExplanationLanguage: 'en' })))
    await done
    expect(h.store.get(currentWordAtom)).toMatchObject({ Chinese: '新词' })
    expect(h.types()).toEqual(['getOneWord'])
  })

  it('applies nothing after an account change', async () => {
    const h = harness()
    withState(h)
    const done = h.callbacks.explanationLanguageChanged('en')
    h.account.clear()
    h.reply('getOneWord', found(dog({ ExplanationLanguage: 'en' })))
    await done
    expect(h.store.get(currentWordAtom)).toMatchObject({ Chinese: '狗' })
    expect(h.types()).toEqual(['getOneWord'])
    expect(h.store.get(aiLookupAtom)).toMatchObject({ status: 'idle' })
  })
})

describe('Retry', () => {
  const withState = (h: ReturnType<typeof harness>) => {
    h.store.set(currentWordAtom, dog({ LoadCount: 7, Known: true }))
  }

  it('retries an unverified language re-read as a no-count re-read of the requested language', async () => {
    const h = harness()
    withState(h)
    const first = h.callbacks.explanationLanguageChanged('en')
    h.reply('getOneWord', UNVERIFIED)
    await first
    expect(h.store.get(sessionUnverifiedAtom)).toBe('lookup')

    h.callbacks.retryUnverified()
    expect(h.store.get(sessionUnverifiedAtom)).toBeNull()
    expect(h.store.get(isTranslatingAtom)).toBe(true)
    h.reply(
      'getOneWord',
      found(dog({ ExplanationLanguage: 'en', Chinese: 'dog' })),
      1
    )
    await h.flush()

    expect(h.store.get(isTranslatingAtom)).toBe(false)
    expect(h.store.get(currentWordAtom)).toMatchObject({
      ExplanationLanguage: 'en',
      LoadCount: 7,
      Known: true,
    })
    expect(h.types()).toEqual([
      'getOneWord',
      'getOneWord',
      'recordPageWordLookup',
    ])
    expect(h.sent[2]).toMatchObject({ reread: true })
    expect(h.types()).not.toContain('recordWordLookup')
  })

  it('a newer switch dismisses the earlier retry notice, and a pending retry cannot overwrite or mirror it', async () => {
    const h = harness()
    withState(h)
    const first = h.callbacks.explanationLanguageChanged('en')
    h.reply('getOneWord', UNVERIFIED)
    await first

    h.callbacks.retryUnverified() // retry for 'en' (getOneWord #1)
    const second = h.callbacks.explanationLanguageChanged('zh-Hans') // #2
    expect(h.store.get(sessionUnverifiedAtom)).toBeNull()

    h.reply('getOneWord', found(dog({ ExplanationLanguage: 'en' })), 1)
    await h.flush()
    expect(h.types()).not.toContain('recordPageWordLookup')

    h.reply('getOneWord', found(dog({ ExplanationLanguage: 'zh-Hans' })), 2)
    await second
    expect(h.store.get(currentWordAtom)).toMatchObject({
      ExplanationLanguage: 'zh-Hans',
    })
    expect(h.sent.filter(m => m.type === 'recordPageWordLookup')).toHaveLength(
      1
    )
  })

  it('a newer switch clears a showing notice itself, and the earlier attempt answering unverified later leaves it clear', async () => {
    const h = harness()
    withState(h)
    const seed = h.callbacks.explanationLanguageChanged('en') // #0
    h.reply('getOneWord', UNVERIFIED)
    await seed
    expect(h.store.get(sessionUnverifiedAtom)).toBe('lookup')

    const earlier = h.callbacks.explanationLanguageChanged('zh-Hans') // #1
    expect(h.store.get(sessionUnverifiedAtom)).toBeNull()
    const newer = h.callbacks.explanationLanguageChanged('en') // #2
    expect(h.store.get(sessionUnverifiedAtom)).toBeNull()

    h.reply('getOneWord', UNVERIFIED, 1)
    await earlier
    expect(h.store.get(sessionUnverifiedAtom)).toBeNull()
    expect(h.sent.filter(m => m.type === 'recordPageWordLookup')).toHaveLength(
      0
    )

    h.reply('getOneWord', found(dog({ ExplanationLanguage: 'en' })), 2)
    await newer
    expect(h.store.get(sessionUnverifiedAtom)).toBeNull()
    expect(h.store.get(currentWordAtom)).toMatchObject({
      ExplanationLanguage: 'en',
    })
    expect(h.sent.filter(m => m.type === 'recordPageWordLookup')).toHaveLength(
      1
    )
  })

  it('still retries an unverified click as a counted lookup', async () => {
    const h = harness()
    const first = h.callbacks.lookUp()
    h.reply('getOneWord', UNVERIFIED)
    await first
    expect(h.store.get(sessionUnverifiedAtom)).toBe('lookup')

    h.callbacks.retryUnverified()
    h.reply('getOneWord', found(dog()), 1)
    await h.flush()
    expect(h.types()).toEqual(['getOneWord', 'getOneWord', 'recordWordLookup'])
  })

  it('retries an unverified AI lookup', async () => {
    ;(lookupWithAi as jest.Mock).mockResolvedValueOnce({
      kind: 'session-unverified',
    })
    ;(lookupWithAi as jest.Mock).mockResolvedValueOnce({ kind: 'none' })
    const h = harness()
    const done = h.callbacks.lookUp()
    h.reply('getOneWord', found(aiMiss(true)))
    await done
    await h.flush()
    expect(h.store.get(sessionUnverifiedAtom)).toBe('ai-lookup')
    h.callbacks.retryUnverified()
    await h.flush()
    expect(lookupWithAi).toHaveBeenCalledTimes(2)
    expect(h.store.get(lookupNoticeAtom)).toBeNull()
  })
})
