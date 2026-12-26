// A copy of enx-chrome/src/lib/__tests__/pronunciation.test.ts; change both together.
import {
  pickEnglishVoice,
  playPronunciation,
  stopPronunciation,
} from '../pronunciation'

const voice = (name: string, lang: string) =>
  ({ name, lang }) as SpeechSynthesisVoice

describe('pickEnglishVoice', () => {
  it('prefers an en-US voice', () => {
    const us = voice('US', 'en-US')
    expect(pickEnglishVoice([voice('GB', 'en-GB'), us])).toBe(us)
  })

  it('takes any English voice when there is no en-US one', () => {
    const gb = voice('GB', 'en-GB')
    expect(pickEnglishVoice([voice('DE', 'de-DE'), gb])).toBe(gb)
  })

  it('returns undefined when no voice is English', () => {
    expect(
      pickEnglishVoice([voice('DE', 'de-DE'), voice('ZH', 'zh-CN')])
    ).toBeUndefined()
  })
})

function deferred<T>() {
  let finish!: (value: T) => void
  const promise = new Promise<T>((resolve) => {
    finish = resolve
  })
  return { promise, finish }
}

describe('playPronunciation', () => {
  let speakMock: jest.Mock
  let cancelMock: jest.Mock
  let voices: SpeechSynthesisVoice[]
  const calls: string[] = []

  beforeEach(() => {
    jest.useFakeTimers()
    calls.length = 0
    voices = []
    speakMock = jest.fn(() => calls.push('speak'))
    cancelMock = jest.fn(() => calls.push('cancel'))
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        speak: speakMock,
        cancel: cancelMock,
        getVoices: () => voices,
      },
      configurable: true,
    })
    // jsdom doesn't implement the Web Speech API at all.
    // @ts-expect-error minimal stand-in for the constructor
    globalThis.SpeechSynthesisUtterance = jest.fn(function (
      this: { text: string; lang: string; voice: SpeechSynthesisVoice | null },
      text: string
    ) {
      this.text = text
      this.lang = ''
      this.voice = null
    })
  })

  afterEach(() => {
    playPronunciation('cleanup')
    jest.useRealTimers()
  })

  const recording = {
    url: 'https://upload.wikimedia.org/example.ogg',
    id: 'example',
    source: 'Commons',
    sourceUrl: 'https://commons.wikimedia.org/example',
    author: 'Reader',
    authorUrl: 'https://commons.wikimedia.org/reader',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  }

  it('plays a recording without speech and publishes its attribution', async () => {
    // @ts-expect-error simulate a browser without the Web Speech API
    delete window.speechSynthesis
    const evidence = { ipa: '/rɛd/', accent: 'en-US', partOfSpeech: 'verb' }
    const resolve = jest.fn(async () => recording)
    const audio = jest.fn(() => ({
      started: Promise.resolve(),
      cancel: jest.fn(),
    }))
    const onRecording = jest.fn()

    playPronunciation('read', { evidence, resolve, audio, onRecording })
    await jest.advanceTimersByTimeAsync(0)

    expect(resolve).toHaveBeenCalledWith(
      'read',
      evidence,
      expect.any(AbortSignal)
    )
    expect(audio).toHaveBeenCalledWith(recording.url)
    expect(onRecording).toHaveBeenCalledWith(recording)
    expect(speakMock).not.toHaveBeenCalled()
  })

  it('uses one deadline for resolution and media start, ignoring late success', async () => {
    const metadata = deferred<typeof recording>()
    const start = deferred<void>()
    const cancel = jest.fn()
    const resolve = jest.fn(() => metadata.promise)
    const audio = jest.fn(() => ({ started: start.promise, cancel }))
    const onRecording = jest.fn()
    playPronunciation('read', { resolve, audio, onRecording })

    await jest.advanceTimersByTimeAsync(1000)
    metadata.finish(recording)
    await jest.advanceTimersByTimeAsync(499)
    expect(audio).toHaveBeenCalledWith(recording.url)
    expect(speakMock).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(1)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(resolve.mock.calls[0]).toEqual([
      'read',
      undefined,
      expect.objectContaining({ aborted: true }),
    ])
    expect(speakMock).toHaveBeenCalledTimes(1)
    expect(speakMock.mock.calls[0][0].text).toBe('read')
    start.finish()
    await jest.advanceTimersByTimeAsync(2000)
    expect(onRecording).not.toHaveBeenCalled()
    expect(speakMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    'miss',
    'resolver error',
    'media error',
    'blocked playback',
  ] as const)('falls back once after %s', async (failure) => {
    const resolve = jest.fn(async () => {
      if (failure === 'resolver error') throw new Error('offline')
      return failure === 'miss' ? null : recording
    })
    const cancel = jest.fn(() => calls.push('audio cancel'))
    const audio = jest.fn(() => {
      if (failure === 'media error') throw new Error('media')
      return { started: Promise.reject(new Error('blocked')), cancel }
    })
    const onRecording = jest.fn()
    playPronunciation('read', { resolve, audio, onRecording })
    await jest.advanceTimersByTimeAsync(2000)
    expect(audio).toHaveBeenCalledTimes(
      failure === 'miss' || failure === 'resolver error' ? 0 : 1
    )
    expect(onRecording).not.toHaveBeenCalled()
    expect(speakMock).toHaveBeenCalledTimes(1)
    expect(speakMock.mock.calls[0][0].text).toBe('read')
    if (failure === 'blocked playback') {
      expect(calls).toEqual(['cancel', 'audio cancel', 'speak'])
    }
  })

  it.each(['speech', 'recording'] as const)(
    'interrupts pending resolution with a newer %s request',
    async (mode) => {
      const pending = deferred<typeof recording>()
      const resolve = jest.fn(() => pending.promise)
      const audio = jest.fn(() => ({
        started: Promise.resolve(),
        cancel: jest.fn(),
      }))
      const onRecording = jest.fn()
      playPronunciation('old', { resolve, audio, onRecording })
      playPronunciation(
        'new',
        mode === 'speech'
          ? undefined
          : {
              resolve: async () => recording,
              audio,
            }
      )
      pending.finish(recording)
      await jest.advanceTimersByTimeAsync(2000)
      expect(resolve.mock.calls[0]).toEqual([
        'old',
        undefined,
        expect.objectContaining({ aborted: true }),
      ])
      expect(audio).toHaveBeenCalledTimes(mode === 'speech' ? 0 : 1)
      expect(onRecording).not.toHaveBeenCalled()
      expect(speakMock).toHaveBeenCalledTimes(mode === 'speech' ? 1 : 0)
    }
  )

  it.each([
    ['pending', 'speech'],
    ['active', 'speech'],
    ['pending', 'recording'],
    ['active', 'recording'],
  ] as const)(
    'cancels %s audio before newer %s playback',
    async (state, mode) => {
      const start = deferred<void>()
      const cancel = jest.fn(() => calls.push('audio cancel'))
      const onRecording = jest.fn()
      playPronunciation('old', {
        resolve: async () => recording,
        audio: () => ({ started: start.promise, cancel }),
        onRecording,
      })
      if (state === 'active') start.finish()
      await jest.advanceTimersByTimeAsync(0)
      expect(onRecording.mock.calls).toEqual(
        state === 'active' ? [[recording]] : []
      )
      voices = [voice('DE', 'de-DE')]
      const newerRecording = {
        ...recording,
        id: 'new',
        url: 'https://upload.wikimedia.org/new.ogg',
      }
      const newerAttribution = jest.fn()
      const newerAudio = jest.fn((_url: string) => {
        calls.push('new audio start')
        return { started: Promise.resolve(), cancel: jest.fn() }
      })
      playPronunciation(
        'new',
        mode === 'speech'
          ? undefined
          : {
              resolve: async () => newerRecording,
              audio: newerAudio,
              onRecording: newerAttribution,
            }
      )
      await jest.advanceTimersByTimeAsync(0)
      start.finish()
      await jest.advanceTimersByTimeAsync(2000)
      expect(calls).toEqual(
        mode === 'speech'
          ? ['cancel', 'audio cancel', 'cancel']
          : ['cancel', 'audio cancel', 'cancel', 'new audio start']
      )
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(onRecording.mock.calls).toEqual(
        state === 'active' ? [[recording]] : []
      )
      expect(newerAttribution.mock.calls).toEqual(
        mode === 'recording' ? [[newerRecording]] : []
      )
      expect(newerAudio.mock.calls).toEqual(
        mode === 'recording' ? [[newerRecording.url]] : []
      )
      expect(speakMock).not.toHaveBeenCalled()
    }
  )

  it('interrupts speech before recording and keeps a successful start past the deadline', async () => {
    playPronunciation('old')
    const audio = jest.fn(() => {
      calls.push('audio start')
      return { started: Promise.resolve(), cancel: jest.fn() }
    })
    playPronunciation('new', { resolve: async () => recording, audio })
    playPronunciation('')
    await jest.advanceTimersByTimeAsync(2000)
    expect(calls).toEqual(['cancel', 'speak', 'cancel', 'audio start'])
    expect(speakMock).toHaveBeenCalledTimes(1)
  })

  it('stops the browser media element before fallback and ignores its late start', async () => {
    const start = deferred<void>()
    const play = jest
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockReturnValue(start.promise)
    const pause = jest
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => {})
    const load = jest
      .spyOn(HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => {})
    const onRecording = jest.fn()
    try {
      playPronunciation('read', { resolve: async () => recording, onRecording })
      await jest.advanceTimersByTimeAsync(1500)
      expect(pause).toHaveBeenCalledTimes(1)
      expect(load).toHaveBeenCalledTimes(1)
      expect(play.mock.contexts[0].hasAttribute('src')).toBe(false)
      start.finish()
      await jest.advanceTimersByTimeAsync(0)
      expect(onRecording).not.toHaveBeenCalled()
      expect(speakMock).toHaveBeenCalledTimes(1)
    } finally {
      play.mockRestore()
      pause.mockRestore()
      load.mockRestore()
    }
  })

  it('times out unresolved metadata and never starts late audio', async () => {
    const pending = deferred<typeof recording>()
    const audio = jest.fn()
    const onRecording = jest.fn()
    playPronunciation('old', {
      resolve: () => pending.promise,
      audio,
      onRecording,
    })
    await jest.advanceTimersByTimeAsync(1500)
    pending.finish(recording)
    await jest.advanceTimersByTimeAsync(0)
    expect(audio).not.toHaveBeenCalled()
    expect(onRecording).not.toHaveBeenCalled()
    expect(speakMock).toHaveBeenCalledTimes(1)
  })

  it('does nothing for an empty word', () => {
    voices = [voice('US', 'en-US')]
    playPronunciation('')
    expect(speakMock).not.toHaveBeenCalled()
  })

  it('cancels, then speaks the word in en-US with the selected English voice', () => {
    const us = voice('US', 'en-US')
    voices = [voice('GB', 'en-GB'), us]

    playPronunciation('hello')

    expect(calls).toEqual(['cancel', 'speak'])
    const utterance = speakMock.mock.calls[0][0]
    expect(utterance.text).toBe('hello')
    expect(utterance.lang).toBe('en-US')
    expect(utterance.voice).toBe(us)
  })

  it('does not speak when the voice list has no English voice', () => {
    voices = [voice('DE', 'de-DE')]
    playPronunciation('hello')
    expect(speakMock).not.toHaveBeenCalled()
  })

  it('speaks in en-US with no voice assigned while the voice list is empty', () => {
    playPronunciation('hello')

    expect(speakMock).toHaveBeenCalledTimes(1)
    const utterance = speakMock.mock.calls[0][0]
    expect(utterance.text).toBe('hello')
    expect(utterance.lang).toBe('en-US')
    expect(utterance.voice).toBeNull()
  })

  it('selects an English voice once the empty voice list has loaded', () => {
    playPronunciation('hello')
    const us = voice('US', 'en-US')
    voices = [us]

    playPronunciation('world')

    expect(speakMock).toHaveBeenCalledTimes(2)
    const utterance = speakMock.mock.calls[1][0]
    expect(utterance.text).toBe('world')
    expect(utterance.voice).toBe(us)
  })

  it('does not throw when the browser has no speechSynthesis', () => {
    // @ts-expect-error simulate a browser without the Web Speech API
    delete window.speechSynthesis
    expect(() => playPronunciation('hello')).not.toThrow()
  })

  it('stopPronunciation cancels pending metadata, pending/active audio and speech without fallback', async () => {
    const metadata = deferred<typeof recording>()
    const onRecording = jest.fn()
    const audio = jest.fn()
    const resolve = jest.fn(() => metadata.promise)

    playPronunciation('read', { resolve, audio, onRecording })
    stopPronunciation()
    metadata.finish(recording)
    await jest.advanceTimersByTimeAsync(2000)

    expect(resolve).toHaveBeenCalledWith(
      'read',
      undefined,
      expect.objectContaining({ aborted: true })
    )
    expect(audio).not.toHaveBeenCalled()
    expect(onRecording).not.toHaveBeenCalled()
    expect(speakMock).not.toHaveBeenCalled()
    expect(cancelMock).toHaveBeenCalledTimes(2)

    const start = deferred<void>()
    const stopAudio = jest.fn()
    playPronunciation('read', {
      resolve: async () => recording,
      audio: () => ({ started: start.promise, cancel: stopAudio }),
      onRecording,
    })
    await jest.advanceTimersByTimeAsync(0)
    stopPronunciation()
    start.finish()
    await jest.advanceTimersByTimeAsync(2000)

    expect(stopAudio).toHaveBeenCalledTimes(1)
    expect(onRecording).not.toHaveBeenCalled()
    expect(speakMock).not.toHaveBeenCalled()
  })
})
