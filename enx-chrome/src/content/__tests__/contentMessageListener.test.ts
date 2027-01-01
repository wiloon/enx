import {
  backgroundAnswer,
  installPageStubs,
  LIVE_ID,
  loadContentScript,
  settle,
  signedInRecordingAccess,
  silenceConsole,
  standDownContentScripts,
} from '@/test/contentPageDriver'

jest.mock('@/config/env')

type Listener = (
  request: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void
) => unknown

const PAGE = `
  <article>
    <h1>Sense and Sensibility</h1>
    <p>The family of Dashwood had long been settled in Sussex. Their estate
      was large, and their residence was at Norland Park, in the centre of their property.</p>
  </article>`

installPageStubs()

let backgroundOverrides: Record<string, () => unknown>
let sentMessages: Array<{ type?: string; action?: string }>

const loadRegisteredListener = async () => {
  const send = await loadContentScript()
  const calls = (chrome.runtime.onMessage.addListener as jest.Mock).mock.calls
  return {
    send,
    listener: calls[calls.length - 1][0] as Listener,
  }
}

beforeEach(() => {
  silenceConsole()
  backgroundOverrides = {}
  sentMessages = []
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: { type?: string; action?: string }, callback?: (r: unknown) => void) => {
      sentMessages.push(message)
      callback?.(backgroundAnswer(message, backgroundOverrides))
    }
  )
  document.head.innerHTML = ''
  document.body.innerHTML = PAGE
})

afterEach(() => {
  delete process.env.VITE_PINNED_SENTENCES_ENABLED
  standDownContentScripts()
  jest.restoreAllMocks()
})

describe('content script onMessage listener', () => {
  it('returns literal true and responds inline for an early activation rejection', async () => {
    const { listener } = await loadRegisteredListener()
    const sendResponse = jest.fn()

    const returned = listener(
      { action: 'activateLearningMode', approval: undefined },
      {},
      sendResponse
    )

    expect(returned).toBe(true)
    expect(sendResponse).toHaveBeenCalledTimes(1)
    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      currentness: 'superseded',
    })
  })

  it.each(['notAnAction', 'toString', 'constructor'])(
    'returns literal true and responds inline for unknown action %s',
    async action => {
      const { listener } = await loadRegisteredListener()
      const sendResponse = jest.fn()

      const returned = listener({ action }, {}, sendResponse)

      expect(returned).toBe(true)
      expect(sendResponse).toHaveBeenCalledTimes(1)
      expect(sendResponse).toHaveBeenCalledWith({
        success: false,
        error: 'Unknown action',
      })
    }
  )

  it('responds inline for a rejected pinnedExcerptResult and later for an accepted one', async () => {
    process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
    backgroundOverrides.learningAccess = () => signedInRecordingAccess
    const { send, listener } = await loadRegisteredListener()
    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })

    const rejected = jest.fn()
    expect(
      listener(
        {
          action: 'pinnedExcerptResult',
          key: 'k-1',
          binding: 'wrong-session',
          retry: false,
        },
        {},
        rejected
      )
    ).toBe(true)
    expect(rejected).toHaveBeenCalledTimes(1)
    expect(rejected).toHaveBeenCalledWith(null)

    const accepted = jest.fn()
    expect(
      listener(
        {
          action: 'pinnedExcerptResult',
          key: 'k-1',
          binding: signedInRecordingAccess.positionSession,
          retry: false,
        },
        {},
        accepted
      )
    ).toBe(true)
    expect(accepted).not.toHaveBeenCalled()
    await settle()
    expect(accepted).toHaveBeenCalledTimes(1)
    expect(accepted).toHaveBeenCalledWith(null)
  })

  it('returns an unavailable preference result when getPreferences fails to reach the background', async () => {
    backgroundOverrides.learningAccess = () => signedInRecordingAccess
    backgroundOverrides.getPreferences = () => undefined
    const { send } = await loadRegisteredListener()

    await expect(
      send({ action: 'refreshExplanationLanguagePreferences' })
    ).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
      error: 'No response',
    })
  })

  it('falls back to signed-in access when learningAccess fails to reach the background', async () => {
    backgroundOverrides.learningAccess = () => undefined
    const { send } = await loadRegisteredListener()

    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    expect(sentMessages.some(m => m.type === 'getReviewWords')).toBe(true)
  })

  it('preserves the message property when enabling rejects with a non-Error object', async () => {
    const { send } = await loadRegisteredListener()
    jest.spyOn(document, 'dispatchEvent').mockImplementationOnce(() => {
      throw { message: 'Storage unavailable' }
    })

    expect(await send({ action: 'enxRun' })).toMatchObject({
      success: false,
      error: 'Storage unavailable',
    })
  })
})
