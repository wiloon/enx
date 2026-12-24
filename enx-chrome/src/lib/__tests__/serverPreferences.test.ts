import {
  PREFERENCES_CACHE_KEY,
  fetchPreferences,
  readCachedPreferences,
  updatePreferences,
  watchCachedPreferences,
  type PreferencesData,
} from '@/lib/serverPreferences'
import { sendMessageToBackground } from '@/services/api'
import { deferred } from '@/test/deferred'

jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))

const send = sendMessageToBackground as jest.Mock
const storage = chrome.storage.local as unknown as {
  get: jest.Mock
  set: jest.Mock
}

const view = (effective: boolean, editable = true) => ({
  value: null,
  effective,
  editable,
})
const prefs = (aiOn: boolean): PreferencesData => ({
  aiWordFallback: view(aiOn),
  aiWordFallbackNoticeAck: view(false),
})

beforeEach(() => {
  jest.resetAllMocks()
  storage.set.mockResolvedValue(undefined)
})

describe('fetchPreferences', () => {
  it('asks the background for the preferences and returns them', async () => {
    send.mockResolvedValue({ success: true, data: prefs(true) })

    expect(await fetchPreferences()).toEqual({ ok: true, data: prefs(true) })
    expect(send).toHaveBeenCalledWith({ type: 'getPreferences' })
  })

  it('leaves publication to the background worker', async () => {
    send.mockResolvedValue({ success: true, data: prefs(true) })
    await fetchPreferences()

    expect(storage.set).not.toHaveBeenCalled()
  })

  it('maps an expired session to signed-out, not to a generic failure', async () => {
    send.mockResolvedValue({
      success: false,
      sessionExpired: true,
      error: 'Your session has expired. Please login again.',
    })

    expect(await fetchPreferences()).toMatchObject({
      ok: false,
      reason: 'signed-out',
    })
  })

  it.each([
    ['an error response', { success: false, error: 'HTTP 500' }, 'HTTP 500'],
    ['no response at all', undefined, 'Could not reach the server'],
    [
      'a body that is not the preferences',
      { success: true, data: { aiWordFallback: 'on' } },
      'The server sent an unexpected response',
    ],
  ])('treats %s as unavailable', async (_name, response, error) => {
    send.mockResolvedValue(response)

    expect(await fetchPreferences()).toEqual({
      ok: false,
      reason: 'unavailable',
      error,
    })
    expect(storage.set).not.toHaveBeenCalled()
  })

  it('treats a failed message to the background as unavailable', async () => {
    send.mockRejectedValue(new Error('Extension context invalidated'))

    expect(await fetchPreferences()).toEqual({
      ok: false,
      reason: 'unavailable',
      error: 'Extension context invalidated',
    })
  })
})

// ADR-129: the explanation language is optional on the wire and in the cache,
// so an older server or cached copy keeps the other preferences working.
describe('explanationLanguage', () => {
  const withLanguage: PreferencesData = {
    ...prefs(true),
    explanationLanguage: {
      value: null,
      effective: 'zh-Hans',
      editable: true,
    },
  }

  it.each([
    ['without the member', prefs(true)],
    ['with the member', withLanguage],
  ])('is parsed from a response and a cache %s', async (_name, data) => {
    send.mockResolvedValue({ success: true, data })
    storage.get.mockResolvedValue({ [PREFERENCES_CACHE_KEY]: { owner: 'user-a', data } })

    expect(await fetchPreferences()).toEqual({ ok: true, data })
    send.mockResolvedValue({ access: 'signed-in', subject: 'user-a' })
    expect(await readCachedPreferences()).toEqual(data)
  })
})

describe('updatePreferences', () => {
  it('sends the partial change and returns the full set the server answers', async () => {
    send.mockResolvedValue({ success: true, data: prefs(false) })

    expect(await updatePreferences({ aiWordFallback: false })).toEqual({
      ok: true,
      data: prefs(false),
    })
    expect(send).toHaveBeenCalledWith({
      type: 'updatePreferences',
      changes: { aiWordFallback: false },
    })
  })

  it('surfaces the server message when the change is refused', async () => {
    send.mockResolvedValue({
      success: false,
      status: 403,
      error:
        'This setting is available with a subscription or a credit balance.',
    })

    expect(await updatePreferences({ aiWordFallback: true })).toEqual({
      ok: false,
      reason: 'unavailable',
      error:
        'This setting is available with a subscription or a credit balance.',
    })
  })

  it('forwards both saves immediately for admission in the worker', async () => {
    send.mockResolvedValue({ success: true, data: prefs(true) })
    const first = updatePreferences({ sentenceSpanPairs: true })
    const second = updatePreferences({ aiWordFallback: true })
    expect(send).toHaveBeenCalledTimes(2)
    await expect(first).resolves.toMatchObject({ ok: true })
    await expect(second).resolves.toMatchObject({ ok: true })
    expect(storage.set).not.toHaveBeenCalled()
  })

})

describe('readCachedPreferences', () => {
  it('rejects an unscoped snapshot even when the server is unavailable', async () => {
    storage.get.mockResolvedValue({ [PREFERENCES_CACHE_KEY]: prefs(true) })
    send.mockResolvedValue({ access: 'signed-in', subject: 'user-a' })
    expect(await readCachedPreferences()).toBeNull()
  })

  it('returns what was last cached for the matching account', async () => {
    storage.get.mockResolvedValue({ [PREFERENCES_CACHE_KEY]: { owner: 'user-a', data: prefs(true) } })
    send.mockResolvedValue({ access: 'signed-in', subject: 'user-a' })

    expect(await readCachedPreferences()).toEqual(prefs(true))
  })

  it.each([
    ['nothing cached', {}],
    ['another account', { [PREFERENCES_CACHE_KEY]: { owner: 'user-b', data: prefs(true) } }],
    ['a corrupted entry', { [PREFERENCES_CACHE_KEY]: { aiWordFallback: 1 } }],
  ])('returns null for %s', async (_name, stored) => {
    storage.get.mockResolvedValue(stored)
    send.mockResolvedValue({ access: 'signed-in', subject: 'user-a' })

    expect(await readCachedPreferences()).toBeNull()
  })

  it.each(['accountInvalidated', 'accountChanged', 'sessionExpired'])('drops a pending ownership response after %s', async action => {
    storage.get.mockResolvedValue({ [PREFERENCES_CACHE_KEY]: { owner: 'user-a', data: prefs(true) } })
    const response = deferred<{ access: string; subject: string }>()
    const started = deferred<void>()
    send.mockImplementation(() => {
      started.resolve()
      return response.promise
    })
    const read = readCachedPreferences()
    await started.promise
    for (const [listener] of jest.mocked(chrome.runtime.onMessage.addListener).mock.calls) {
      listener({ action }, {}, () => {})
    }
    response.resolve({ access: 'signed-in', subject: 'user-a' })
    expect(await read).toBeNull()
  })

  it('returns null when storage throws', async () => {
    storage.get.mockRejectedValue(new Error('storage unavailable'))

    expect(await readCachedPreferences()).toBeNull()
  })
})

it('notifies only for matching snapshots and drops a delayed notification after invalidation', async () => {
  const changed = jest.fn()
  const unsubscribe = watchCachedPreferences(changed)
  const listener = jest.mocked(chrome.storage.onChanged.addListener).mock.calls[0]![0]
  const invalidate = jest.mocked(chrome.runtime.onMessage.addListener).mock.calls[0]![0]
  const publish = (owner: string) => listener({
    [PREFERENCES_CACHE_KEY]: { newValue: { owner, data: prefs(true) } },
  }, 'local')
  send.mockResolvedValue({ access: 'signed-in', subject: 'user-a' })
  publish('user-b')
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(changed).toHaveBeenLastCalledWith(null)
  publish('user-a')
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(changed).toHaveBeenLastCalledWith(prefs(true))
  publish('user-a')
  invalidate({ action: 'accountInvalidated' }, {}, () => {})
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(changed).toHaveBeenLastCalledWith(null)
  unsubscribe()
})
