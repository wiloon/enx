import { deferred } from '@/test/deferred'
import { installFakeSpeechSynthesis } from '@/test/fakeSpeechSynthesis'
import { createChromePronunciationController } from '../chromePronunciation'
import { stopPronunciation } from '../pronunciation'
import type {
  PronunciationRecordingReply,
  ResolvedPronunciationRecording,
} from '../pronunciationRecording'

const recording: ResolvedPronunciationRecording = {
  id: '4201',
  url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/En-us-dogs.ogg',
  source: 'wikimedia-commons',
  sourceUrl: 'https://commons.wikimedia.org/wiki/File:En-us-dogs.ogg',
  author: 'Speaker One',
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  credit: {
    display: {
      text: 'Custom Credit',
      links: ['https://commons.wikimedia.org/wiki/User:SpeakerOne'],
    },
    creator: { text: 'Speaker One' },
    source: { text: 'Own work' },
    notices: {
      Attribution: {
        text: 'Credit required',
        links: ['https://example.org/notice'],
      },
    },
  },
}

describe('createChromePronunciationController', () => {
  let speakMock: jest.Mock
  let cancelMock: jest.Mock

  beforeEach(() => {
    jest.useFakeTimers()
    ;({ speakMock, cancelMock } = installFakeSpeechSynthesis())
  })

  afterEach(() => {
    stopPronunciation()
    jest.useRealTimers()
  })

  it('plays a recording hit with full structured credit and no speech fallback', async () => {
    const sendMessage = jest.fn(async () => ({
      status: 'available',
      recording,
    }))
    const audio = jest.fn(() => ({
      started: Promise.resolve(),
      cancel: jest.fn(),
    }))
    const onRecording = jest.fn()
    const controller = createChromePronunciationController({
      sendMessage,
      audio,
      nextRequestId: () => 'req-1',
    })

    controller.play('dog’s', { tabId: 7, onRecording })
    await jest.advanceTimersByTimeAsync(0)

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'getPronunciationRecording',
      word: 'dog’s',
      requestId: 'req-1',
      tabId: 7,
    })
    expect(audio).toHaveBeenCalledWith(recording.url)
    expect(onRecording).toHaveBeenCalledWith(recording)
    expect(speakMock).not.toHaveBeenCalled()
  })

  it('falls back once to exact clicked word synthesis on miss or failed audio', async () => {
    const sendMessage = jest
      .fn()
      .mockResolvedValueOnce({ status: 'missing' })
      .mockResolvedValueOnce({ status: 'available', recording })
    const audio = jest.fn(() => ({
      started: Promise.reject(new Error('CSP blocked')),
      cancel: jest.fn(),
    }))
    const onRecording = jest.fn()
    let seq = 0
    const controller = createChromePronunciationController({
      sendMessage,
      audio,
      nextRequestId: () => `req-${++seq}`,
    })

    controller.play('dog’s', { onRecording })
    await jest.advanceTimersByTimeAsync(2000)
    expect(speakMock).toHaveBeenCalledTimes(1)
    expect(speakMock.mock.calls[0][0].text).toBe('dog’s')

    controller.play('dog’s', { onRecording })
    await jest.advanceTimersByTimeAsync(2000)
    expect(speakMock).toHaveBeenCalledTimes(2)
    expect(speakMock.mock.calls[1][0].text).toBe('dog’s')
    expect(onRecording).not.toHaveBeenCalled()
  })

  it('propagates deadline abort to worker cancelPronunciation and suppresses late recording', async () => {
    const pending = deferred<PronunciationRecordingReply>()
    const sendMessage = jest.fn(async (msg: { type: string }) => {
      if (msg.type === 'getPronunciationRecording') return pending.promise
      return { success: true }
    })
    const audio = jest.fn()
    const onRecording = jest.fn()
    const controller = createChromePronunciationController({
      sendMessage,
      audio,
      nextRequestId: () => 'req-slow',
    })

    controller.play('dog’s', { tabId: 7, onRecording })
    await jest.advanceTimersByTimeAsync(1500)

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'cancelPronunciation',
      requestId: 'req-slow',
      tabId: 7,
    })
    expect(speakMock).toHaveBeenCalledTimes(1)
    expect(speakMock.mock.calls[0][0].text).toBe('dog’s')

    pending.resolve({ status: 'available', recording })
    await jest.advanceTimersByTimeAsync(500)

    expect(audio).not.toHaveBeenCalled()
    expect(onRecording).not.toHaveBeenCalled()
    expect(speakMock).toHaveBeenCalledTimes(1)
  })

  it('cancels active audio, speech and attribution only when remote stop targets the active requestId', async () => {
    const audioCancel = jest.fn()
    const onRecording = jest.fn()
    const onStop = jest.fn()
    const sendMessage = jest.fn(async () => ({
      status: 'available',
      recording,
    }))
    const controller = createChromePronunciationController({
      sendMessage,
      audio: () => ({ started: Promise.resolve(), cancel: audioCancel }),
      nextRequestId: () => 'req-active',
    })

    controller.play('read', { tabId: 7, onRecording, onStop })
    await jest.advanceTimersByTimeAsync(0)
    expect(onRecording).toHaveBeenCalledTimes(1)
    cancelMock.mockClear()

    // A stale stop for an older request or missing id must be ignored.
    controller.handleRemoteStop('req-older')
    controller.handleRemoteStop(undefined)
    expect(audioCancel).not.toHaveBeenCalled()
    expect(onStop).not.toHaveBeenCalled()
    expect(cancelMock).not.toHaveBeenCalled()

    // A stop targeting the currently active request cancels playback, speech, and attribution.
    controller.handleRemoteStop('req-active')
    expect(audioCancel).toHaveBeenCalledTimes(1)
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(cancelMock).toHaveBeenCalledTimes(1)
  })

  it('ignores a stale remote stop while a newer local click is still resolving', async () => {
    const newerPending = deferred<PronunciationRecordingReply>()
    const sendMessage = jest.fn(async (msg: { type: string }) => {
      if (msg.type === 'getPronunciationRecording') return newerPending.promise
      return { success: true }
    })
    const audio = jest.fn(() => ({
      started: Promise.resolve(),
      cancel: jest.fn(),
    }))
    const onRecording = jest.fn()
    const onStop = jest.fn()
    const controller = createChromePronunciationController({
      sendMessage,
      audio,
      nextRequestId: () => 'req-new',
    })

    controller.play('new', { tabId: 7, onRecording, onStop })
    controller.handleRemoteStop('req-old')

    expect(onStop).not.toHaveBeenCalled()

    newerPending.resolve({ status: 'available', recording })
    await jest.advanceTimersByTimeAsync(0)

    expect(audio).toHaveBeenCalledWith(recording.url)
    expect(onRecording).toHaveBeenCalledWith(recording)
    expect(speakMock).not.toHaveBeenCalled()
  })

  it('suppresses late attribution when superseded by a newer click', async () => {
    const first = deferred<PronunciationRecordingReply>()
    const second = deferred<PronunciationRecordingReply>()
    const sendMessage = jest.fn(async (msg: { type: string; word?: string }) => {
      if (msg.type === 'cancelPronunciation') return { success: true }
      return msg.word === 'old' ? first.promise : second.promise
    })
    const onFirst = jest.fn()
    const onSecond = jest.fn()
    const onFirstStop = jest.fn()
    let seq = 0
    const controller = createChromePronunciationController({
      sendMessage,
      audio: () => ({ started: Promise.resolve(), cancel: jest.fn() }),
      nextRequestId: () => `req-${++seq}`,
    })

    controller.play('old', { onRecording: onFirst, onStop: onFirstStop })
    controller.play('new', { onRecording: onSecond })

    expect(onFirstStop).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'cancelPronunciation',
      requestId: 'req-1',
    })

    first.resolve({ status: 'available', recording })
    await jest.advanceTimersByTimeAsync(0)
    expect(onFirst).not.toHaveBeenCalled()

    const newer = { ...recording, id: '9999' }
    second.resolve({ status: 'available', recording: newer })
    await jest.advanceTimersByTimeAsync(0)
    expect(onSecond).toHaveBeenCalledWith(newer)
  })

  it('treats an aborted worker reply before local stop as cancellation without speech fallback', async () => {
    const pending = deferred<PronunciationRecordingReply>()
    const sendMessage = jest.fn(async (msg: { type: string }) => {
      if (msg.type === 'getPronunciationRecording') return pending.promise
      return { success: true }
    })
    const audio = jest.fn()
    const onRecording = jest.fn()
    const onStop = jest.fn()
    const controller = createChromePronunciationController({
      sendMessage,
      audio,
      nextRequestId: () => 'req-superseded',
    })

    controller.play('old', { tabId: 7, onRecording, onStop })
    pending.resolve({ status: 'aborted' })
    await jest.advanceTimersByTimeAsync(2000)

    expect(speakMock).not.toHaveBeenCalled()
    expect(audio).not.toHaveBeenCalled()
    expect(onRecording).not.toHaveBeenCalled()
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'cancelPronunciation' })
    )
  })
})
