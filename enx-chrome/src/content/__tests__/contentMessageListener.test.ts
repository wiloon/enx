import {
  backgroundAnswer,
  installPageStubs,
  LIVE_ID,
  loadContentScriptListener,
  settle,
  signedInRecordingAccess,
  silenceConsole,
  standDownContentScripts,
} from '@/test/contentPageDriver'

jest.mock('@/config/env')

const PAGE = `
  <article>
    <h1>Sense and Sensibility</h1>
    <p>The family of Dashwood had long been settled in Sussex. Their estate
      was large, and their residence was at Norland Park, in the centre of their property.</p>
  </article>`

installPageStubs()

let backgroundOverrides: Record<string, () => unknown>
let sentMessages: Array<{ type?: string; action?: string }>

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
    const { listener } = await loadContentScriptListener()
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
      const { listener } = await loadContentScriptListener()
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
    const { send, listener } = await loadContentScriptListener()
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
    const { send } = await loadContentScriptListener()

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
    const { send } = await loadContentScriptListener()

    expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
    expect(sentMessages.some(m => m.type === 'getReviewWords')).toBe(true)
  })

  it('preserves the message property when enabling rejects with a non-Error object', async () => {
    const { send } = await loadContentScriptListener()
    jest.spyOn(document, 'dispatchEvent').mockImplementationOnce(() => {
      throw { message: 'Storage unavailable' }
    })

    expect(await send({ action: 'enxRun' })).toMatchObject({
      success: false,
      error: 'Storage unavailable',
    })
  })

  it('writes a local language choice in the listener turn and answers on a later turn', async () => {
    const { listener, send } = await loadContentScriptListener()
    const local = jest.fn()

    listener(
      { action: 'setCurrentExplanationLanguage', explanationLanguage: 'zh-Hans' },
      {},
      local
    )

    expect(local).not.toHaveBeenCalled()
    expect(sentMessages).toContainEqual({
      type: 'currentExplanationLanguageChanged',
      explanationLanguage: 'zh-Hans',
      switchEnabled: true,
    })

    const stale = jest.fn()
    const announced = sentMessages.length
    listener(
      {
        action: 'setCurrentExplanationLanguage',
        explanationLanguage: 'en',
        startup: { topDocumentId: 'top', activationId: 'gone', generation: 1 },
      },
      {},
      stale
    )

    expect(stale).not.toHaveBeenCalled()
    expect(sentMessages).toHaveLength(announced)

    await settle()
    expect(local).toHaveBeenCalledTimes(1)
    expect(local).toHaveBeenCalledWith({ success: true })
    expect(stale).toHaveBeenCalledTimes(1)
    expect(stale).toHaveBeenCalledWith(undefined)
    expect(sentMessages).toHaveLength(announced)
    await expect(send({ action: 'getCurrentExplanationLanguage' })).resolves.toEqual({
      explanationLanguage: 'zh-Hans',
      switchEnabled: true,
    })
  })

  it('does not let a language choice validated for the previous startup change the next session', async () => {
    const parent = Object.getOwnPropertyDescriptor(window, 'parent')!
    Object.defineProperty(window, 'parent', { configurable: true, value: {} })
    let onAuthorize: (() => void) | undefined
    try {
      const { send } = await loadContentScriptListener(
        { uiOrigins: [] },
        undefined,
        async () => {
          const owners = await import('@/lib/learningModeOwner')
          const create = owners.createLearningModeOwner
          jest.spyOn(owners, 'createLearningModeOwner').mockImplementation(() => {
            const owner = create()
            const authorize = owner.authorize.bind(owner)
            owner.authorize = options => {
              const deliver = onAuthorize
              onAuthorize = undefined
              deliver?.()
              return authorize(options)
            }
            return owner
          })
        }
      )
      ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
        (message: { type?: string }, callback?: (response: unknown) => void) => {
          sentMessages.push(message)
          if (message?.type === 'authorizeSelectedChild') {
            callback?.({ allowed: true })
            return
          }
          if (message?.type === 'learningAccess') {
            callback?.({ access: 'anonymous' })
            return
          }
          callback?.(backgroundAnswer(message, backgroundOverrides))
        }
      )
      const startup = (generation: number) => ({
        topDocumentId: 'top',
        activationId: `activation-${generation}`,
        generation,
      })

      await expect(
        send({ action: 'startSelectedChild', startup: startup(1) })
      ).resolves.toMatchObject({ ok: true })

      // Admission of the next startup runs in a later turn. Deliver the
      // previous startup's choice at that boundary, after its check would
      // have passed and before the new session is installed.
      let previousChoice!: Promise<unknown>
      onAuthorize = () => {
        previousChoice = send({
          action: 'setCurrentExplanationLanguage',
          explanationLanguage: 'zh-Hans',
          startup: startup(1),
        })
      }
      await send({
        action: 'startSelectedChild',
        startup: startup(2),
        requireSignedIn: true,
      })

      await expect(previousChoice).resolves.toEqual({ success: true })
      await expect(
        send({
          action: 'getCurrentExplanationLanguage',
          startup: startup(2),
        })
      ).resolves.toEqual({ switchEnabled: true })
    } finally {
      Object.defineProperty(window, 'parent', parent)
    }
  })
})
