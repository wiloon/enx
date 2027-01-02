import { createBackgroundMessageDispatcher } from '@/background/messageDispatcher'

describe('background message dispatcher', () => {
  it('dispatches a registered message with request and sender', async () => {
    const getOneWord = jest.fn(async (request, sender) => ({
      success: true,
      data: { word: request.word, tabId: sender.tab?.id },
    }))
    const dispatcher = createBackgroundMessageDispatcher<'getOneWord'>({
      getOneWord,
    })

    const sender = { tab: { id: 12 } } as chrome.runtime.MessageSender
    const dispatched = dispatcher.dispatch(
      'getOneWord',
      { type: 'getOneWord', word: 'cat' },
      sender
    )

    expect(dispatched.handled).toBe(true)
    if (!dispatched.handled) return
    await expect(dispatched.response).resolves.toEqual({
      success: true,
      data: { word: 'cat', tabId: 12 },
    })
    expect(getOneWord).toHaveBeenCalledWith(
      { type: 'getOneWord', word: 'cat' },
      sender
    )
    expect(dispatcher.names).toEqual(['getOneWord'])
  })

  it('returns unhandled for unregistered names, non-strings, and Object.prototype keys', () => {
    const dispatcher = createBackgroundMessageDispatcher<'getExplanationLanguage'>({
      getExplanationLanguage: () => ({
        success: true,
        explanationLanguage: 'zh-Hans',
      }),
    })
    const sender = {} as chrome.runtime.MessageSender

    expect(dispatcher.dispatch('hello', { type: 'hello' }, sender)).toEqual({
      handled: false,
    })
    expect(dispatcher.dispatch(undefined, {}, sender)).toEqual({
      handled: false,
    })
    expect(dispatcher.dispatch('toString', { type: 'toString' }, sender)).toEqual({
      handled: false,
    })
    expect(
      dispatcher.dispatch('constructor', { type: 'constructor' }, sender)
    ).toEqual({ handled: false })
  })

  it('derives names from the live registry object including spread handlers', () => {
    const extra = {
      getReviewWords: async () => ({ success: true }),
    }
    const dispatcher = createBackgroundMessageDispatcher({
      getExplanationLanguage: () => ({
        success: true,
        explanationLanguage: 'zh-Hans' as const,
      }),
      ...extra,
    })

    expect([...dispatcher.names].sort()).toEqual([
      'getExplanationLanguage',
      'getReviewWords',
    ])
  })
})
