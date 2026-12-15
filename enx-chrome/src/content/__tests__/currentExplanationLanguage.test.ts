// ADR-147: the content script owns the tab's current explanation language. The
// side panel reads and sets it by message, and every accepted set is announced
// so the panel follows a change made in the popover too.

import {
  loadContentScript,
  standDownContentScripts,
} from '@/test/contentPageDriver'

jest.mock('@/config/env')

const runtimeSent = () =>
  (chrome.runtime.sendMessage as jest.Mock).mock.calls.map(([m]) => m)

beforeEach(() => {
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
  it('answers nothing before any set, sets, announces the change and answers the new value', async () => {
    const send = await loadContentScript()

    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({})

    expect(
      await send({
        action: 'setCurrentExplanationLanguage',
        explanationLanguage: 'en',
      })
    ).toEqual({ success: true })
    expect(runtimeSent()).toContainEqual({
      type: 'currentExplanationLanguageChanged',
      explanationLanguage: 'en',
    })

    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({
      explanationLanguage: 'en',
    })
  })
})
