import { deferred } from '@/test/deferred'
import { parsePronunciationResponse } from '../pronunciationRecording'
import {
  ANONYMOUS_PRONUNCIATION_RECORDING_PATH,
  createPronunciationWorker,
  PRONUNCIATION_RECORDING_PATH,
} from '../pronunciationWorker'

const apiPayload = {
  status: 'available',
  recording: {
    id: 4201,
    url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/En-us-dogs.ogg',
    source: 'wikimedia-commons',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:En-us-dogs.ogg',
    author: 'Speaker One',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    credit: {
      display: {
        text: 'Custom Display Attribution',
        links: ['https://commons.wikimedia.org/wiki/User:SpeakerOne'],
      },
      creator: {
        text: 'Speaker One',
        links: ['https://commons.wikimedia.org/wiki/User:SpeakerOne'],
      },
      source: {
        text: 'Own work',
        links: ['https://commons.wikimedia.org/wiki/File:En-us-dogs.ogg'],
      },
      notices: {
        UsageTerms: {
          text: 'Share alike under CC BY-SA 4.0',
          links: ['https://creativecommons.org/licenses/by-sa/4.0/legalcode'],
        },
      },
    },
  },
}

describe('parsePronunciationResponse', () => {
  it('maps numeric id to string and keeps full structured credit', () => {
    const parsed = parsePronunciationResponse(apiPayload)
    expect(parsed).toEqual({
      status: 'available',
      recording: {
        id: '4201',
        url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/En-us-dogs.ogg',
        source: 'wikimedia-commons',
        sourceUrl: 'https://commons.wikimedia.org/wiki/File:En-us-dogs.ogg',
        author: 'Speaker One',
        license: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        credit: apiPayload.recording.credit,
      },
    })
  })

  it('rejects non-Wikimedia or non-HTTPS audio URLs', () => {
    expect(
      parsePronunciationResponse({
        status: 'available',
        recording: {
          ...apiPayload.recording,
          url: 'https://evil.example.com/audio.ogg',
        },
      })
    ).toEqual({ status: 'unavailable' })

    expect(
      parsePronunciationResponse({
        status: 'available',
        recording: {
          ...apiPayload.recording,
          url: 'http://upload.wikimedia.org/wikipedia/commons/a/ab/En-us-dogs.ogg',
        },
      })
    ).toEqual({ status: 'unavailable' })
  })
})

describe('createPronunciationWorker', () => {
  function setup(overrides: Partial<Parameters<typeof createPronunciationWorker>[0]> = {}) {
    const fetchMock = jest.fn()
    const makeSignedInRequest = jest.fn()
    const notifyTabStop = jest.fn()
    const notifyPanelStop = jest.fn()
    const worker = createPronunciationWorker({
      fetch: fetchMock as unknown as typeof fetch,
      apiBaseUrl: 'https://api.example.test',
      isAnonymous: async () => false,
      learningAccessCurrent: async () => 'signed-in',
      makeSignedInRequest,
      notifyTabStop,
      notifyPanelStop,
      ...overrides,
    })
    return { worker, fetchMock, makeSignedInRequest, notifyTabStop, notifyPanelStop }
  }

  it('posts exact word-only JSON to signed-in route with retries disabled', async () => {
    const { worker, makeSignedInRequest, fetchMock } = setup()
    makeSignedInRequest.mockResolvedValue({ success: true, data: apiPayload })

    const reply = await worker.resolveRecording({
      word: 'dog’s',
      requestId: 'req-1',
      tabId: 7,
      fromSidePanel: false,
    })

    expect(reply.status).toBe('available')
    if (reply.status === 'available') {
      expect(reply.recording.id).toBe('4201')
      expect(reply.recording.credit.display.text).toBe('Custom Display Attribution')
    }
    expect(makeSignedInRequest).toHaveBeenCalledTimes(1)
    expect(makeSignedInRequest).toHaveBeenCalledWith(
      PRONUNCIATION_RECORDING_PATH,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ word: 'dog’s' }),
        signal: expect.any(AbortSignal),
      }),
      expect.objectContaining({
        retry: false,
        gatewayRetry: false,
      })
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(worker.activeCount()).toBe(0)
  })

  it('posts exact word-only JSON to anonymous route for eligible anonymous users', async () => {
    const { worker, fetchMock, makeSignedInRequest } = setup({
      isAnonymous: async () => true,
      learningAccessCurrent: async () => 'anonymous',
    })
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => apiPayload,
    })

    const reply = await worker.resolveRecording({
      word: 'dog’s',
      requestId: 'req-anon',
      tabId: 7,
    })

    expect(reply.status).toBe('available')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.example.test${ANONYMOUS_PRONUNCIATION_RECORDING_PATH}`,
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: 'dog’s' }),
        signal: expect.any(AbortSignal),
      })
    )
    expect(makeSignedInRequest).not.toHaveBeenCalled()
    expect(worker.activeCount()).toBe(0)
  })

  it('preserves ADR-160 Decision 2: signed-out users do not fall back to anonymous route', async () => {
    const { worker, fetchMock, makeSignedInRequest } = setup({
      isAnonymous: async () => false,
      learningAccessCurrent: async () => 'signed-out',
    })

    const reply = await worker.resolveRecording({
      word: 'dog’s',
      requestId: 'req-signed-out',
      tabId: 7,
    })

    expect(reply).toEqual({ status: 'unavailable' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(makeSignedInRequest).not.toHaveBeenCalled()
    expect(worker.activeCount()).toBe(0)
  })

  it('propagates cancelRecording to worker fetch AbortSignal and releases state', async () => {
    let rejectFetch!: (reason?: unknown) => void
    const pending = new Promise<Response>((_resolve, reject) => {
      rejectFetch = reject
    })
    let capturedSignal: AbortSignal | undefined
    const { worker } = setup({
      isAnonymous: async () => true,
      learningAccessCurrent: async () => 'anonymous',
      fetch: jest.fn((_url, init) => {
        capturedSignal = init?.signal ?? undefined
        return pending
      }) as unknown as typeof fetch,
    })

    const promise = worker.resolveRecording({
      word: 'read',
      requestId: 'req-abort',
      tabId: 7,
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(worker.activeCount()).toBe(1)
    expect(capturedSignal?.aborted).toBe(false)

    worker.cancelRecording({ requestId: 'req-abort' })
    expect(capturedSignal?.aborted).toBe(true)
    expect(worker.activeCount()).toBe(0)

    rejectFetch(new DOMException('Aborted', 'AbortError'))
    await expect(promise).resolves.toEqual({ status: 'aborted' })
    expect(worker.activeCount()).toBe(0)
  })

  it('supersedes only same-tab requests and notifies the other surface, leaving other tabs alone', async () => {
    const signals: Record<string, AbortSignal | undefined> = {}
    const pendingByWord: Record<string, ReturnType<typeof deferred<{ success: boolean; data?: unknown }>>> = {
      first: deferred(),
      otherTab: deferred(),
      second: deferred(),
    }
    const { worker, notifyTabStop, notifyPanelStop } = setup({
      makeSignedInRequest: jest.fn((_ep, opts) => {
        const { word } = JSON.parse(String(opts.body)) as { word: string }
        signals[word] = opts.signal ?? undefined
        return pendingByWord[word].promise
      }),
    })

    const r1 = worker.resolveRecording({
      word: 'first',
      requestId: 'req-1',
      tabId: 7,
      fromSidePanel: false,
    })
    const rOther = worker.resolveRecording({
      word: 'otherTab',
      requestId: 'req-other',
      tabId: 9,
      fromSidePanel: false,
    })
    await Promise.resolve()
    await Promise.resolve()

    const r2 = worker.resolveRecording({
      word: 'second',
      requestId: 'req-2',
      tabId: 7,
      fromSidePanel: true,
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(signals.first?.aborted).toBe(true)
    expect(signals.otherTab?.aborted).toBe(false)
    expect(signals.second?.aborted).toBe(false)
    expect(notifyTabStop).toHaveBeenCalledTimes(1)
    expect(notifyTabStop).toHaveBeenCalledWith(7, 'req-1')
    expect(notifyPanelStop).toHaveBeenCalledTimes(1)
    expect(notifyPanelStop).toHaveBeenCalledWith(7, 'req-1')

    pendingByWord.first.resolve({ success: true, data: apiPayload })
    pendingByWord.otherTab.resolve({ success: true, data: apiPayload })
    pendingByWord.second.resolve({ success: true, data: apiPayload })

    await expect(r1).resolves.toEqual({ status: 'aborted' })
    await expect(rOther).resolves.toMatchObject({ status: 'available' })
    await expect(r2).resolves.toMatchObject({ status: 'available' })
    expect(worker.activeCount()).toBe(0)
  })

  it('notifies the superseded requestId even after the earlier metadata fetch completed', async () => {
    const { worker, makeSignedInRequest, notifyTabStop, notifyPanelStop } =
      setup()
    makeSignedInRequest.mockResolvedValue({ success: true, data: apiPayload })

    await expect(
      worker.resolveRecording({
        word: 'first',
        requestId: 'req-1',
        tabId: 7,
        fromSidePanel: false,
      })
    ).resolves.toMatchObject({ status: 'available' })
    expect(worker.activeCount()).toBe(0)
    expect(notifyTabStop).not.toHaveBeenCalled()
    expect(notifyPanelStop).not.toHaveBeenCalled()

    await expect(
      worker.resolveRecording({
        word: 'second',
        requestId: 'req-2',
        tabId: 7,
        fromSidePanel: true,
      })
    ).resolves.toMatchObject({ status: 'available' })

    expect(notifyTabStop).toHaveBeenCalledTimes(1)
    expect(notifyTabStop).toHaveBeenCalledWith(7, 'req-1')
    expect(notifyPanelStop).toHaveBeenCalledTimes(1)
    expect(notifyPanelStop).toHaveBeenCalledWith(7, 'req-1')

    await expect(
      worker.resolveRecording({
        word: 'third',
        requestId: 'req-3',
        tabId: 7,
        fromSidePanel: false,
      })
    ).resolves.toMatchObject({ status: 'available' })

    expect(notifyTabStop).toHaveBeenCalledTimes(1)
    expect(notifyPanelStop).toHaveBeenCalledTimes(2)
    expect(notifyPanelStop).toHaveBeenLastCalledWith(7, 'req-2')
  })

  it('returns unavailable without retrying when an older API returns 404', async () => {
    const { worker, makeSignedInRequest } = setup()
    makeSignedInRequest.mockResolvedValue({ success: false, status: 404 })

    const reply = await worker.resolveRecording({
      word: 'read',
      requestId: 'req-404',
      tabId: 7,
    })

    expect(reply).toEqual({ status: 'unavailable' })
    expect(makeSignedInRequest).toHaveBeenCalledTimes(1)
  })
})
