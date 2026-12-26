import {
  parsePronunciationRecording,
  playWebPronunciation,
  pronunciationSourceLabel,
  type WebPronunciationApi,
} from '../webPronunciation'
import { playPronunciation } from '../pronunciation'
import {
  cc0ApiRecording,
  createDeferred,
  fullApiRecording,
  installSpeechMock,
} from '@/test/pronunciationTestHelpers'

describe('parsePronunciationRecording', () => {
  it('converts numeric Commons id to string and preserves structured credit', () => {
    const parsed = parsePronunciationRecording({
      status: 'available',
      recording: fullApiRecording,
    })

    expect(parsed).toEqual({
      ...fullApiRecording,
      id: '20',
    })
  })

  it('accepts empty CC0 credit and empty author', () => {
    const parsed = parsePronunciationRecording({
      status: 'available',
      recording: cc0ApiRecording,
    })

    expect(parsed).toEqual({
      ...cc0ApiRecording,
      id: '21',
    })
  })

  it.each([
    ['missing', { status: 'missing' }],
    ['unavailable', { status: 'unavailable' }],
    ['older incompatible body', { found: true }],
    [
      'non-HTTPS media URL',
      {
        status: 'available',
        recording: {
          ...cc0ApiRecording,
          url: 'http://upload.wikimedia.org/a.ogg',
        },
      },
    ],
    [
      'non-numeric id',
      {
        status: 'available',
        recording: { ...cc0ApiRecording, id: '21' },
      },
    ],
    [
      'missing credit',
      {
        status: 'available',
        recording: { ...cc0ApiRecording, credit: undefined },
      },
    ],
  ])('returns null for %s', (_label, payload) => {
    expect(parsePronunciationRecording(payload)).toBeNull()
  })

  it('drops unsafe links from credit while keeping safe http/https links', () => {
    const parsed = parsePronunciationRecording({
      status: 'available',
      recording: {
        ...fullApiRecording,
        credit: {
          ...fullApiRecording.credit,
          display: {
            text: 'Credit',
            links: ['javascript:alert(1)', 'https://example.org/safe'],
          },
        },
      },
    })

    expect(parsed?.credit.display.links).toEqual(['https://example.org/safe'])
  })

  it('formats wikimedia-commons as Wikimedia Commons', () => {
    expect(pronunciationSourceLabel('wikimedia-commons')).toBe(
      'Wikimedia Commons'
    )
    expect(pronunciationSourceLabel('other-source')).toBe('other-source')
  })
})

describe('playWebPronunciation', () => {
  let speak: jest.Mock

  function startPlayback(
    word: string,
    pronunciationRecording: WebPronunciationApi['pronunciationRecording']
  ) {
    const api: WebPronunciationApi = {
      pronunciationRecording: jest.fn(pronunciationRecording),
    }
    const audio = jest.fn(() => ({
      started: Promise.resolve(),
      cancel: jest.fn(),
    }))
    const onRecording = jest.fn()
    playWebPronunciation(word, { api, audio }, onRecording)
    return { api, audio, onRecording }
  }

  beforeEach(() => {
    jest.useFakeTimers()
    speak = installSpeechMock().speak
  })

  afterEach(() => {
    playPronunciation('cleanup')
    jest.useRealTimers()
  })

  it('plays the recording through the shared player and publishes full credit', async () => {
    const { api, audio, onRecording } = startPlayback('dog’s', async () => ({
      success: true,
      data: { status: 'available', recording: fullApiRecording },
    }))
    await jest.advanceTimersByTimeAsync(0)

    expect(api.pronunciationRecording).toHaveBeenCalledWith(
      'dog’s',
      expect.any(AbortSignal)
    )
    expect(audio).toHaveBeenCalledWith(fullApiRecording.url)
    expect(onRecording).toHaveBeenCalledWith({
      ...fullApiRecording,
      id: '20',
    })
    expect(speak).not.toHaveBeenCalled()
  })

  it('aborts the in-flight request and falls back once at the 1500ms deadline', async () => {
    const pending = createDeferred<{ success: true; data: unknown }>()
    const { api, audio, onRecording } = startPlayback(
      'dog’s',
      () => pending.promise
    )

    await jest.advanceTimersByTimeAsync(1499)
    expect(speak).not.toHaveBeenCalled()

    await jest.advanceTimersByTimeAsync(1)
    const signal = (api.pronunciationRecording as jest.Mock).mock.calls[0][1]
    expect(signal.aborted).toBe(true)
    expect(speak).toHaveBeenCalledTimes(1)
    expect(speak.mock.calls[0][0].text).toBe('dog’s')

    pending.resolve({
      success: true,
      data: { status: 'available', recording: fullApiRecording },
    })
    await jest.advanceTimersByTimeAsync(500)
    expect(audio).not.toHaveBeenCalled()
    expect(onRecording).not.toHaveBeenCalled()
  })

  it.each([
    ['404 from older API', { success: false, status: 404, error: 'Not Found' }],
    [
      '405 from older API',
      { success: false, status: 405, error: 'Method Not Allowed' },
    ],
    ['unavailable status', { success: true, data: { status: 'unavailable' } }],
    ['missing status', { success: true, data: { status: 'missing' } }],
  ])(
    'falls back once to speaking the submitted form on %s',
    async (_label, response) => {
      const { onRecording } = startPlayback('dog’s', async () => response)
      await jest.advanceTimersByTimeAsync(0)

      expect(onRecording).not.toHaveBeenCalled()
      expect(speak).toHaveBeenCalledTimes(1)
      expect(speak.mock.calls[0][0].text).toBe('dog’s')
    }
  )
})
