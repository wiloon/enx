import {
  autoEnableOnSignInReturnOnTab,
  disableLearningModeOnTab,
  enableLearningModeOnTab,
  getArticleChoiceOnTab,
  getFeedbackContextOnTab,
  getLearningModeStatusOnTab,
} from '@/lib/enableLearningMode'

import {
  noReceiverError,
  noTopReceiver,
  routeToFrame,
} from '@/test/frameMessaging'

describe('enableLearningModeOnTab', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      content_scripts: [{ js: ['assets/content.tsx-loader-abc123.js'] }],
    })
  })

  it('sends enxRun directly when the content script is already listening', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      routeToFrame(() => ({ success: true }))
    )

    const result = await enableLearningModeOnTab(7)

    expect(result).toEqual({ success: true })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(1)
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'enxRun' },
      { frameId: 0 }
    )
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it.each([
    ['not-english', 'Refresh this page and try turning on Catglish again.'],
    ['no-words', 'No readable text was found on this page.'],
  ])('normalizes the top frame legacy %s response', async (reason, error) => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      routeToFrame(() => ({ success: false, reason, error: 'legacy' }))
    )
    expect(await enableLearningModeOnTab(7)).toEqual({
      success: false,
      reason,
      error,
    })
  })

  it('injects the content script and retries when nothing is listening yet', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      routeToFrame(() => {
        if (!(chrome.scripting.executeScript as jest.Mock).mock.calls.length) {
          throw noReceiverError()
        }
        return { success: true }
      })
    )
    ;(chrome.scripting.executeScript as jest.Mock).mockResolvedValue(undefined)

    const result = await enableLearningModeOnTab(7)

    expect(result).toEqual({ success: true })
    expect(chrome.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7 },
      files: ['assets/content.tsx-loader-abc123.js'],
    })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(2)
  })

  it('retries past the loader-vs-listener race instead of surfacing the raw no-receiver error', async () => {
    // The injected file is CRXJS's loader IIFE: it kicks off an async
    // import() of the real bundle and resolves immediately, before that
    // import (and the addListener call inside it) has finished. The retry
    // right after executeScript() can still hit "no receiver" once or
    // twice before the real script is actually listening.
    ;(chrome.tabs.sendMessage as jest.Mock)
      .mockRejectedValueOnce(noReceiverError()) // pre-injection probe
      .mockRejectedValueOnce(noReceiverError()) // first retry: loader still importing
      .mockRejectedValueOnce(noReceiverError()) // second retry: still importing
      .mockResolvedValueOnce({ success: true }) // third retry: listener is up
    ;(chrome.scripting.executeScript as jest.Mock).mockResolvedValue(undefined)

    jest.useFakeTimers()
    try {
      const resultPromise = enableLearningModeOnTab(7)
      await jest.runAllTimersAsync()
      const result = await resultPromise

      expect(result).toEqual({ success: true })
      expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(4)
    } finally {
      jest.useRealTimers()
    }
  })

  it('gives up with a clean error, not the raw browser message, once retries are exhausted', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      routeToFrame(noTopReceiver)
    )
    ;(chrome.scripting.executeScript as jest.Mock).mockResolvedValue(undefined)

    jest.useFakeTimers()
    try {
      const resultPromise = enableLearningModeOnTab(7)
      await jest.runAllTimersAsync()
      const result = await resultPromise

      expect(result).toEqual({
        success: false,
        reason: 'error',
        error: 'Something went wrong while processing this page.',
      })
      expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(5)
    } finally {
      jest.useRealTimers()
    }
  })

  it('reports injection-blocked when the browser refuses to script the page', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      routeToFrame(noTopReceiver)
    )
    const browserError = new Error('Cannot access a chrome:// URL')
    ;(chrome.scripting.executeScript as jest.Mock).mockRejectedValue(
      browserError
    )
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const result = await enableLearningModeOnTab(7)

      expect(result).toEqual({
        success: false,
        reason: 'injection-blocked',
        error: "Catglish can't run on this page.",
      })
      expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(1)
      // The popup shows only the generic line; the browser's own reason
      // must reach the console so the cause can be diagnosed.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('injection blocked on tab 7'),
        browserError
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('reports injection-blocked when the manifest lists no content script', async () => {
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      content_scripts: [{ js: [] }],
    })
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      routeToFrame(noTopReceiver)
    )
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      await expect(enableLearningModeOnTab(7)).resolves.toEqual({
        success: false,
        reason: 'injection-blocked',
        error: "Catglish can't run on this page.",
      })
      expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('injection blocked on tab 7'),
        expect.objectContaining({
          message: 'No content script registered in the manifest',
        })
      )
    } finally {
      warn.mockRestore()
    }
  })
})

describe('getLearningModeStatusOnTab', () => {
  beforeEach(() => {
    jest.resetAllMocks()
  })

  it("asks the tab's top frame and returns its status", async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue({
      status: { status: 'ready' },
    })

    const result = await getLearningModeStatusOnTab(7)

    expect(result).toEqual({ status: 'ready' })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'getLearningModeStatus' },
      { frameId: 0 }
    )
  })

  it('treats a tab with no content script as off, without injecting one', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(noReceiverError())

    expect(await getLearningModeStatusOnTab(7)).toEqual({ status: 'off' })
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it('treats a content script that does not know the action as off', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue({
      success: false,
      error: 'Unknown action',
    })

    expect(await getLearningModeStatusOnTab(7)).toEqual({ status: 'off' })
  })
})

describe('disableLearningModeOnTab', () => {
  beforeEach(() => {
    jest.resetAllMocks()
  })

  it('sends enxStop to the top frame', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue({ success: true })

    await disableLearningModeOnTab(7)

    expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(1)
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'enxStop' },
      { frameId: 0 }
    )
  })

  it('treats a tab with no content script as already off, without injecting one', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(noReceiverError())

    await expect(disableLearningModeOnTab(7)).resolves.toBeUndefined()
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it('passes any other messaging failure on to the caller', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(
      new Error('No tab with id: 7')
    )

    await expect(disableLearningModeOnTab(7)).rejects.toThrow(
      'No tab with id: 7'
    )
  })
})

it('starts article picking on an uninjected page without enabling learning mode first', async () => {
  const { sendPageActionOnTab } = await import('../enableLearningMode')
  jest.useFakeTimers()
  try {
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      content_scripts: [{ js: ['loader.js'] }],
    })
    ;(chrome.tabs.sendMessage as jest.Mock)
      .mockReset()
      .mockRejectedValueOnce(noReceiverError())
      .mockResolvedValue({ success: true })
    ;(chrome.scripting.executeScript as jest.Mock).mockResolvedValue(undefined)
    const response = sendPageActionOnTab(7, 'chooseArticle')
    await jest.runAllTimersAsync()
    expect(await response).toEqual({ success: true })
    expect((chrome.tabs.sendMessage as jest.Mock).mock.calls).toEqual(
      Array(2).fill([7, { action: 'chooseArticle' }, { frameId: 0 }])
    )
  } finally {
    jest.useRealTimers()
  }
})

describe('getArticleChoiceOnTab', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      content_scripts: [{ js: ['loader.js'] }],
    })
  })

  it("returns the content script's own status when it is listening", async () => {
    const status = {
      success: true,
      available: true,
      choice: { source: 'your-choice', saved: true },
    }
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(status)

    expect(await getArticleChoiceOnTab(7, true)).toEqual(status)
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'getArticleChoice' },
      { frameId: 0 }
    )
  })

  it('reports automatic detection for a tab with no content script, without injecting one', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(noReceiverError())

    expect(await getArticleChoiceOnTab(7, true)).toEqual({
      success: true,
      available: true,
    })
    expect(await getArticleChoiceOnTab(7, false)).toEqual({
      success: true,
      available: false,
    })
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it('passes any other messaging failure on to the caller', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(
      new Error('No tab with id: 7')
    )

    await expect(getArticleChoiceOnTab(7, true)).rejects.toThrow(
      'No tab with id: 7'
    )
  })
})

describe('autoEnableOnSignInReturnOnTab', () => {
  beforeEach(() => {
    jest.resetAllMocks()
  })

  it("asks only the tab's top frame to auto-enable again", async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue({ success: true })

    await expect(autoEnableOnSignInReturnOnTab(7)).resolves.toBeUndefined()

    expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(1)
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'autoEnableOnSignInReturn' },
      { frameId: 0 }
    )
  })

  it('leaves a tab with no content script alone, without injecting one', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(noReceiverError())

    await expect(autoEnableOnSignInReturnOnTab(7)).resolves.toBeUndefined()
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it('passes any other messaging failure on to the caller', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(
      new Error('No tab with id: 7')
    )

    await expect(autoEnableOnSignInReturnOnTab(7)).rejects.toThrow(
      'No tab with id: 7'
    )
  })
})

describe('getFeedbackContextOnTab', () => {
  beforeEach(() => {
    jest.resetAllMocks()
  })

  it("asks the tab's top frame and returns what the page adds", async () => {
    const context = { learningMode: true, adapter: 'generic' }
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(context)

    expect(await getFeedbackContextOnTab(7)).toEqual(context)
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'getFeedbackContext' },
      { frameId: 0 }
    )
  })

  it('says learning mode is off when the content script gives no answer', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)

    expect(await getFeedbackContextOnTab(7)).toEqual({ learningMode: false })
  })

  it('says learning mode is off for a tab the browser will not message', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(
      new Error('No tab with id: 7')
    )

    expect(await getFeedbackContextOnTab(7)).toEqual({ learningMode: false })
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })
})
