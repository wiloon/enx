// ADR-147: the content script owns the tab's current explanation language. The
// side panel reads and sets it by message, and every accepted set is announced
// so the panel follows a change made in the popover too.

import {
  backgroundAnswer,
  clickWord,
  installPageStubs,
  languagePreferences,
  loadContentScript,
  lookupAnswer,
  settle,
  standDownContentScripts,
} from '@/test/contentPageDriver'

import { PREFERENCES_CACHE_KEY } from '@/lib/serverPreferences'

jest.mock('@/config/env')

const runtimeSent = () =>
  (chrome.runtime.sendMessage as jest.Mock).mock.calls.map(([m]) => m)

const configurePreferences = (language: 'en' | 'zh-Hans', enabled: boolean) => ({
  success: true,
  data: languagePreferences(language, enabled),
})

const mockBackground = (answer: (type?: string) => unknown) =>
  (chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    ({ type }, callback) => {
      const result = answer(type)
      const response = Promise.resolve(type === 'learningAccess'
        ? { access: 'signed-in', subject: 'user-a', ...(result as object) } : result)
      if (callback) void response.then(callback)
      return response
    }
  )

installPageStubs()

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'log').mockImplementation(() => {})
  ;(chrome.runtime.sendMessage as jest.Mock).mockResolvedValue({
    success: true,
  })
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
})

afterEach(() => {
  standDownContentScripts()
  jest.restoreAllMocks()
})

describe('the tab current explanation language over messages', () => {
  it('applies the saved language before a panel refresh answers and rejects temporary choices', async () => {
    const send = await loadContentScript()
    const choose = (explanationLanguage: string) =>
      send({ action: 'setCurrentExplanationLanguage', explanationLanguage })
    await choose('zh-Hans')
    mockBackground(type => type === 'getPreferences'
      ? configurePreferences('en', false)
      : { success: true, access: 'signed-in' }
    )

    expect(await send({ action: 'refreshExplanationLanguagePreferences' }))
      .toMatchObject({ ok: true })
    expect(await choose('zh-Hans')).toEqual({ success: false })
    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({
      explanationLanguage: 'en',
      switchEnabled: false,
    })

    mockBackground(() => configurePreferences('en', true))
    await send({ action: 'refreshExplanationLanguagePreferences' })
    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({
      explanationLanguage: 'en',
      switchEnabled: true,
    })
    expect(await choose('zh-Hans')).toEqual({ success: true })
  })

  it('clears a visit override when switching back to the confirmed default', async () => {
    const send = await loadContentScript()
    mockBackground(() => configurePreferences('zh-Hans', true))
    await send({ action: 'refreshExplanationLanguagePreferences' })
    await send({ action: 'setCurrentExplanationLanguage', explanationLanguage: 'en' })
    await send({ action: 'setCurrentExplanationLanguage', explanationLanguage: 'zh-Hans' })
    mockBackground(() => configurePreferences('en', true))
    await send({ action: 'refreshExplanationLanguagePreferences' })
    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({ switchEnabled: true })
  })

  it.each([false, true])('recognizes an externally saved default when clearing a visit override (failed refresh: %s)', async failedRefresh => {
    const send = await loadContentScript()
    mockBackground(() => configurePreferences('zh-Hans', true))
    await send({ action: 'refreshExplanationLanguagePreferences' })
    await send({ action: 'setCurrentExplanationLanguage', explanationLanguage: 'en' })
    if (failedRefresh) {
      mockBackground(type => type === 'getPreferences'
        ? { success: false, error: 'Could not reach the server' }
        : { success: true, access: 'signed-in' }
      )
      expect(await send({ action: 'refreshExplanationLanguagePreferences' }))
        .toMatchObject({ ok: false, reason: 'unavailable' })
    }
    for (const [listener] of (chrome.storage.onChanged.addListener as jest.Mock).mock.calls) {
      listener({ [PREFERENCES_CACHE_KEY]: { newValue: { owner: 'user-a', data: languagePreferences('en', true) } } }, 'local')
    }
    await settle()
    await send({ action: 'setCurrentExplanationLanguage', explanationLanguage: 'zh-Hans' })
    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({
      explanationLanguage: 'zh-Hans', switchEnabled: true,
    })
    await send({ action: 'setCurrentExplanationLanguage', explanationLanguage: 'en' })
    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({ switchEnabled: true })
  })

  it.each(['accountChanged', 'sessionExpired'])(
    'discards a pending account snapshot on %s and initializes the next account',
    async action => {
      const send = await loadContentScript()
      const refresh = () => send({ action: 'refreshExplanationLanguagePreferences' })
      let access = 'signed-in'
      let answer: unknown = configurePreferences('en', false)
      mockBackground(type => type === 'getPreferences' ? answer : { success: true, access })
      await refresh()

      let finish!: (reply: unknown) => void
      let requested!: () => void
      const started = new Promise<void>(resolve => { requested = resolve })
      answer = new Promise(resolve => { finish = resolve })
      mockBackground(type => {
        if (type === 'learningAccess') return { success: true, access }
        if (type === 'getAnonymousEntry') {
          return { outcome: 'found', ecp: { ...lookupAnswer('reader').ecp, ExplanationLanguage: 'en' } }
        }
        if (type !== 'getPreferences') return backgroundAnswer({ type, word: 'reader' })
        requested()
        return answer
      })
      const pending = refresh()
      await started
      await send({ action })
      access = 'anonymous'
      finish(configurePreferences('en', false))
      await pending
      const count = () => runtimeSent().filter(m => m.type === 'getPreferences').length
      const before = count()
      await refresh()
      expect(count()).toBe(before)
      expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({ switchEnabled: true })
      document.body.innerHTML = '<article><p>The patient reader studies unfamiliar words and returns here to review them.</p></article>'
      const paragraph = document.querySelector('p')!
      expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
      await clickWord(paragraph, 'reader')
      const popover = () => document.querySelector('#enx-anchored-overlay')!.shadowRoot!
      const chinese = () => popover().querySelector<HTMLButtonElement>('button[aria-label="Simplified Chinese"]')
      expect(chinese()).toBeEnabled()
      chinese()!.click()
      await settle()
      expect(runtimeSent().filter(m => m.type === 'getAnonymousEntry')).toEqual([
        { type: 'getAnonymousEntry', word: 'reader' },
        { type: 'getAnonymousEntry', word: 'reader', explanationLanguage: 'zh-Hans' },
      ])
      expect(popover().querySelector('[data-testid="word-popover-save-language"]')).toBeNull()
      expect(count()).toBe(before)

      access = 'signed-in'
      await send({ action: 'accountChanged' })
      answer = configurePreferences('zh-Hans', false)
      expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
      await clickWord(paragraph, 'reader')
      expect(chinese()).toBeNull()
      expect(runtimeSent()).toContainEqual({
        type: 'getOneWord', word: 'reader', explanationLanguage: 'zh-Hans',
      })
      expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({
        explanationLanguage: 'zh-Hans', switchEnabled: false,
      })
    }
  )

  it('answers nothing before any set, sets, announces the change and answers the new value', async () => {
    const send = await loadContentScript()

    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({ switchEnabled: true })

    expect(
      await send({
        action: 'setCurrentExplanationLanguage',
        explanationLanguage: 'en',
      })
    ).toEqual({ success: true })
    expect(runtimeSent()).toContainEqual({
      type: 'currentExplanationLanguageChanged',
      explanationLanguage: 'en',
      switchEnabled: true,
    })

    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({
      explanationLanguage: 'en',
      switchEnabled: true,
    })
  })
})
