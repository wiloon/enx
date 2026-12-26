import { act, fireEvent, render, screen } from '@testing-library/react'
import { Provider, createStore } from 'jotai'

jest.mock('@/config/env', () => ({
  config: { frontendBaseUrl: 'http://localhost:3000' },
}))
jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))
jest.mock('@/sidepanel/CurrentExplanationLanguage', () => () => null)
jest.mock('@/hooks/usePanelExplanationLanguage', () =>
  jest.requireActual('@/test/fakePanelExplanationLanguage')
)
jest.mock('@/lib/aiLookup', () =>
  jest.requireActual('@/test/fakeAiLookup').createFakeAiLookup()
)
jest.mock('@/lib/serverPreferences', () => ({ fetchPreferences: jest.fn() }))
jest.mock('@/components/ExplanationLanguageSwitch', () => () => null)

import WordPopover from '@/components/WordPopover'
import SidePanel from '@/sidepanel/SidePanel'
import { sendMessageToBackground } from '@/services/api'
import { stopChromePronunciation } from '@/lib/chromePronunciation'
import { latestPageWordKey } from '@/lib/sidePanel'
import type {
  PronunciationRecordingReply,
  ResolvedPronunciationRecording,
} from '@/lib/pronunciationRecording'
import { currentWordAtom, errorAtom, isTranslatingAtom } from '@/store/atoms'
import { deferred } from '@/test/deferred'
import { installFakeSpeechSynthesis } from '@/test/fakeSpeechSynthesis'
import { installPanelHistoryChrome } from '@/test/installPanelHistoryChrome'
import type { WordData } from '@/types'

const send = sendMessageToBackground as jest.Mock

const CUSTOM_RECORDING: ResolvedPronunciationRecording = {
  id: '4201',
  url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/En-us-dogs.ogg',
  source: 'wikimedia-commons',
  sourceUrl: 'https://commons.wikimedia.org/wiki/File:En-us-dogs.ogg',
  author: 'Speaker One',
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  credit: {
    display: {
      text: 'Custom Display Credit',
      links: ['https://commons.wikimedia.org/wiki/User:SpeakerOne'],
    },
    creator: {
      text: 'Creator Name',
      links: ['https://commons.wikimedia.org/wiki/User:CreatorName'],
    },
    source: {
      text: 'Recorded in studio',
      links: ['https://example.org/studio-source'],
    },
    notices: {
      Attribution: {
        text: 'Please attribute author',
        links: ['https://example.org/notice-policy'],
      },
    },
  },
}

const DOG_NORMALIZED_DEFINITION: WordData = {
  Key: 'dog',
  English: 'dog',
  Pronunciation: 'dɔɡ',
  PronunciationUS: '/dɔɡ/',
  Chinese: 'n. 狗',
  LoadCount: 1,
  Known: false,
  WordType: 0,
}

describe('real speaker controls: exact word form, fallback and attribution', () => {
  let speakMock: jest.Mock
  let playSpy: jest.SpyInstance
  let pauseSpy: jest.SpyInstance
  let loadSpy: jest.SpyInstance

  const renderDogPopover = () => {
    const store = createStore()
    store.set(currentWordAtom, DOG_NORMALIZED_DEFINITION)
    store.set(isTranslatingAtom, false)
    store.set(errorAtom, null)
    render(
      <Provider store={store}>
        <WordPopover
          word="dog’s"
          onClose={jest.fn()}
          onMarkKnown={jest.fn()}
          onOpenSentencePanel={jest.fn()}
        />
      </Provider>
    )
  }

  beforeEach(() => {
    jest.useFakeTimers()
    jest.clearAllMocks()
    ;({ speakMock } = installFakeSpeechSynthesis())
    // jscpd:ignore-start (Chrome and Web independently mock browser media in separate Jest projects)
    playSpy = jest
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined)
    pauseSpy = jest
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => {})
    loadSpy = jest
      .spyOn(HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => {})
    // jscpd:ignore-end (only media element mock setup is shared with the Web test)
  })

  afterEach(() => {
    act(() => {
      stopChromePronunciation()
    })
    playSpy.mockRestore()
    pauseSpy.mockRestore()
    loadSpy.mockRestore()
    jest.useRealTimers()
  })

  it('WordPopover sends exact clicked dog’s with normalized dog IPA and falls back to dog’s', async () => {
    send.mockResolvedValue({ status: 'missing' })
    renderDogPopover()

    fireEvent.click(screen.getByTestId('word-popover-play-pronunciation'))
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0)
    })

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'getPronunciationRecording',
        word: 'dog’s',
      })
    )
    const sent = send.mock.calls[0][0]
    expect(sent).not.toHaveProperty('ipa')
    expect(sent).not.toHaveProperty('evidence')
    expect(speakMock).toHaveBeenCalledTimes(1)
    expect(speakMock.mock.calls[0][0].text).toBe('dog’s')
    expect(screen.queryByTestId('pronunciation-attribution')).toBeNull()
  })

  it('WordPopover exposes custom credit, notices and links accessibly only after onRecording, and suppresses superseded late responses', async () => {
    const firstReply = deferred<PronunciationRecordingReply>()
    const secondReply = deferred<PronunciationRecordingReply>()
    let calls = 0
    send.mockImplementation((msg: { type: string }) => {
      if (msg.type === 'cancelPronunciation') return Promise.resolve({ success: true })
      calls += 1
      return calls === 1 ? firstReply.promise : secondReply.promise
    })
    const startSecond = deferred<void>()
    playSpy.mockReturnValue(startSecond.promise)
    renderDogPopover()

    const speaker = screen.getByTestId('word-popover-play-pronunciation')
    fireEvent.click(speaker)
    // Superseded by a second click before the first resolves.
    fireEvent.click(speaker)

    // Late response for the first click must not render attribution.
    await act(async () => {
      firstReply.resolve({ status: 'available', recording: CUSTOM_RECORDING })
      await jest.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByTestId('pronunciation-attribution')).toBeNull()

    // Second response arrives, audio is still pending -> still no attribution.
    await act(async () => {
      secondReply.resolve({ status: 'available', recording: CUSTOM_RECORDING })
      await jest.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByTestId('pronunciation-attribution')).toBeNull()

    // Audio confirms started -> onRecording renders accessible attribution.
    await act(async () => {
      startSecond.resolve()
      await jest.advanceTimersByTimeAsync(0)
    })
    const region = screen.getByRole('region', {
      name: 'Pronunciation attribution',
    })
    expect(speaker).toHaveAttribute('aria-describedby', region.id)
    expect(region).toHaveTextContent('Custom Display Credit')
    expect(region).toHaveTextContent('Creator Name')
    expect(region).toHaveTextContent('Recorded in studio')
    expect(region).toHaveTextContent('Please attribute author')

    const hrefs = Array.from(region.querySelectorAll('a')).map(a =>
      a.getAttribute('href')
    )
    expect(hrefs).toEqual(
      expect.arrayContaining([
        CUSTOM_RECORDING.sourceUrl,
        CUSTOM_RECORDING.licenseUrl,
        'https://commons.wikimedia.org/wiki/User:SpeakerOne',
        'https://commons.wikimedia.org/wiki/User:CreatorName',
        'https://example.org/studio-source',
        'https://example.org/notice-policy',
      ])
    )
  })

  it('SidePanel sends card word dog’s before normalization, renders attribution and clears on same-tab stopPronunciation', async () => {
    window.history.replaceState({}, '', '/sidepanel.html?tabId=7')
    CSS.highlights.clear()
    const { fireStorageChange } = installPanelHistoryChrome({ tabId: 7 })
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)
    send.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'getPronunciationRecording') {
        return { status: 'available', recording: CUSTOM_RECORDING }
      }
      return { success: true }
    })

    render(<SidePanel />)
    await screen.findByTestId('sidepanel-empty-state')

    act(() => {
      fireStorageChange(
        {
          [latestPageWordKey(7)]: {
            newValue: {
              word: 'dog’s',
              ecp: DOG_NORMALIZED_DEFINITION,
              createdAt: 1,
              eventId: 'evt-dogs',
            },
          },
        },
        'session'
      )
    })

    const speaker = await screen.findByTestId(
      'sidepanel-play-pronunciation-dog’s'
    )
    fireEvent.click(speaker)
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0)
    })

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'getPronunciationRecording',
        word: 'dog’s',
        tabId: 7,
      })
    )
    const region = screen.getByRole('region', {
      name: 'Pronunciation attribution',
    })
    expect(speaker).toHaveAttribute('aria-describedby', region.id)
    expect(region).toHaveTextContent('Custom Display Credit')

    const recordingCall = send.mock.calls.find(
      ([msg]) =>
        (msg as { type?: string }).type === 'getPronunciationRecording'
    )?.[0] as { requestId: string } | undefined
    expect(recordingCall?.requestId).toBeTruthy()

    // Other tab's stopPronunciation must not clear tab 7's attribution.
    const listeners = (chrome.runtime.onMessage.addListener as jest.Mock).mock
      .calls
      .map(call => call[0] as (msg: unknown) => void)
    act(() => {
      for (const listener of listeners) {
        listener({
          type: 'stopPronunciation',
          tabId: 99,
          requestId: recordingCall!.requestId,
        })
      }
    })
    expect(screen.getByTestId('pronunciation-attribution')).toBeInTheDocument()

    // A stale stopPronunciation for an older requestId on the same tab must not clear attribution.
    act(() => {
      for (const listener of listeners) {
        listener({
          type: 'stopPronunciation',
          tabId: 7,
          requestId: 'stale-older-req',
        })
      }
    })
    expect(screen.getByTestId('pronunciation-attribution')).toBeInTheDocument()

    // Same tab's stopPronunciation for the active requestId cancels playback and clears attribution.
    act(() => {
      for (const listener of listeners) {
        listener({
          type: 'stopPronunciation',
          tabId: 7,
          requestId: recordingCall!.requestId,
        })
      }
    })
    expect(screen.queryByTestId('pronunciation-attribution')).toBeNull()
    expect(pauseSpy).toHaveBeenCalled()
  })
})
