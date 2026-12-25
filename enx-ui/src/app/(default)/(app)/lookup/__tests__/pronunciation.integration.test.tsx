import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import WordLookupPage from '../page'
import { apiService } from '@/services/api'
import { playPronunciation } from '@/lib/pronunciation'
import {
  cc0ApiRecording,
  createDeferred,
  fullApiRecording,
  installSpeechMock,
} from '@/test/pronunciationTestHelpers'

jest.mock('@/hooks/useIsAdmin', () => ({
  useIsAdmin: () => ({ isAdmin: false, isLoading: false }),
}))

type MockFetchResponse = {
  ok: boolean
  status: number
  statusText: string
  json: () => Promise<unknown>
}

const jsonResponse = (data: unknown, status = 200): MockFetchResponse => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: status === 200 ? 'OK' : 'Error',
  json: async () => data,
})

function renderLookupPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <WordLookupPage />
    </QueryClientProvider>
  )
}

async function submitAndFlush(word: string) {
  const input = screen.getByLabelText('Enter English word')
  fireEvent.change(input, { target: { value: word } })
  fireEvent.submit(input.closest('form')!)
  await act(async () => {
    await jest.advanceTimersByTimeAsync(0)
  })
}

async function clickSpeakerAndCaptureCalls(fetchMock: jest.Mock) {
  const before = fetchMock.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Play pronunciation' }))
  await act(async () => {
    await jest.advanceTimersByTimeAsync(0)
  })
  return fetchMock.mock.calls.slice(before)
}

function mockDictionaryDogLookup(
  fetchMock: jest.Mock,
  onRecording: () => Promise<MockFetchResponse> | MockFetchResponse
) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.includes('/api/dictionary/entries')) {
      return jsonResponse([
        {
          Id: 'w-dog',
          English: 'dog',
          Pronunciation: 'dɒɡ',
          Chinese: 'n. 狗',
          Status: 'found',
        },
      ])
    }
    if (url.includes('/api/me/word-lookups')) {
      return jsonResponse({ queryCount: 2, known: false })
    }
    if (url.includes('/api/me/preferences')) {
      return jsonResponse({})
    }
    if (url.includes('/api/pronunciation/recording')) {
      return onRecording()
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
}

describe('WordLookupPage pronunciation integration', () => {
  let speak: jest.Mock
  let playSpy: jest.SpyInstance
  let pauseSpy: jest.SpyInstance
  let loadSpy: jest.SpyInstance
  let fetchMock: jest.Mock

  beforeEach(() => {
    jest.useFakeTimers()
    speak = installSpeechMock().speak
    playSpy = jest
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined)
    pauseSpy = jest
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => {})
    loadSpy = jest
      .spyOn(HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => {})
    fetchMock = jest.fn()
    global.fetch = fetchMock
    apiService.setAccessToken('session-token')
  })

  afterEach(() => {
    playPronunciation('cleanup')
    playSpy.mockRestore()
    pauseSpy.mockRestore()
    loadSpy.mockRestore()
    apiService.setAccessToken('')
    jest.useRealTimers()
  })

  it('sends only {"word":"dog’s"} for dictionary result despite displayed dog/IPA, isolates requests, and exposes full credit', async () => {
    mockDictionaryDogLookup(fetchMock, () =>
      jsonResponse({ status: 'available', recording: fullApiRecording })
    )

    renderLookupPage()
    await submitAndFlush('dog’s')

    expect(screen.getByRole('heading', { name: 'dog' })).toBeInTheDocument()
    expect(screen.getByText('/dɒɡ/')).toBeInTheDocument()

    const afterClickCalls = await clickSpeakerAndCaptureCalls(fetchMock)
    expect(afterClickCalls).toHaveLength(1)
    const [url, init] = afterClickCalls[0]
    expect(url).toBe('/api/pronunciation/recording')
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"word":"dog’s"}')
    expect(init.headers['Authorization']).toBe('Bearer session-token')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(playSpy).toHaveBeenCalledTimes(1)
    expect((playSpy.mock.contexts[0] as HTMLAudioElement).src).toBe(
      fullApiRecording.url
    )
    expect(speak).not.toHaveBeenCalled()

    const creditToggle = screen.getByRole('button', { name: 'Audio credit' })
    expect(creditToggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(creditToggle)
    expect(creditToggle).toHaveAttribute('aria-expanded', 'true')

    const region = screen.getByRole('region', {
      name: 'Pronunciation attribution',
    })
    expect(region).toHaveTextContent('Wikimedia Commons')
    expect(
      screen.getByRole('link', { name: 'Wikimedia Commons' })
    ).toHaveAttribute('href', fullApiRecording.sourceUrl)
    expect(region).toHaveTextContent('Reader')
    expect(
      screen.getByRole('link', { name: 'https://example.org/reader' })
    ).toHaveAttribute('href', 'https://example.org/reader')
    expect(screen.getByRole('link', { name: 'CC-BY-4.0' })).toHaveAttribute(
      'href',
      fullApiRecording.licenseUrl
    )
    expect(region).toHaveTextContent('Credit as Reader')
    expect(
      screen.getByRole('link', { name: 'https://example.org/credit' })
    ).toHaveAttribute('href', 'https://example.org/credit')
    expect(region).toHaveTextContent('Original archive')
    expect(
      screen.getByRole('link', { name: 'https://example.org/archive' })
    ).toHaveAttribute('href', 'https://example.org/archive')
    expect(region).toHaveTextContent('Permission')
    expect(region).toHaveTextContent('Retain this notice')
    expect(
      screen.getByRole('link', { name: 'https://example.org/notice' })
    ).toHaveAttribute('href', 'https://example.org/notice')
  })

  it('sends only {"word":"dog’s"} for AI result speaker and speaks dog’s on fallback without extra API calls', async () => {
    let aiCalls = 0
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/api/dictionary/entries')) {
        return jsonResponse([
          {
            Word: 'dog’s',
            Status: 'not_found',
            AIFallback: { CanUse: true },
          },
        ])
      }
      if (url.includes('/api/me/preferences')) {
        return jsonResponse({ aiNoticeSeen: true })
      }
      if (url.includes('/api/dictionary/ai-word')) {
        aiCalls++
        return jsonResponse({
          found: true,
          word: {
            Id: 'w-ai-dog',
            English: 'dog',
            Pronunciation: 'dɒɡ',
            Chinese: 'n. 狗的',
          },
        })
      }
      if (url.includes('/api/me/word-lookups')) {
        return jsonResponse({ queryCount: 1, known: false })
      }
      if (url.includes('/api/pronunciation/recording')) {
        return jsonResponse({ status: 'unavailable' })
      }
      throw new Error(`unexpected fetch: ${url}`)
    })

    renderLookupPage()
    await submitAndFlush('dog’s')

    fireEvent.click(screen.getByRole('button', { name: 'Look up with AI' }))
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0)
    })

    expect(screen.getByTitle('Defined by AI')).toBeInTheDocument()
    const afterClickCalls = await clickSpeakerAndCaptureCalls(fetchMock)
    expect(afterClickCalls).toHaveLength(1)
    expect(afterClickCalls[0][0]).toBe('/api/pronunciation/recording')
    expect(afterClickCalls[0][1].body).toBe('{"word":"dog’s"}')
    expect(aiCalls).toBe(1)
    expect(speak).toHaveBeenCalledTimes(1)
    expect(speak.mock.calls[0][0].text).toBe('dog’s')
    expect(screen.queryByRole('button', { name: 'Audio credit' })).toBeNull()
  })

  it('accepts empty CC0 credit, clears stale credit on new attempt/fallback, and propagates abort at the 1500ms boundary', async () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    let recordingCall = 0
    const pendingThird = createDeferred<MockFetchResponse>()
    mockDictionaryDogLookup(fetchMock, () => {
      recordingCall++
      if (recordingCall === 1) {
        return jsonResponse({
          status: 'available',
          recording: cc0ApiRecording,
        })
      }
      if (recordingCall === 2) {
        return jsonResponse({ error: 'Not Found' }, 404)
      }
      return pendingThird.promise
    })

    renderLookupPage()
    await submitAndFlush('dog’s')

    const speaker = screen.getByRole('button', { name: 'Play pronunciation' })

    // 1st click: CC0 with empty credit fields
    await clickSpeakerAndCaptureCalls(fetchMock)
    fireEvent.click(screen.getByRole('button', { name: 'Audio credit' }))
    const region = screen.getByRole('region', {
      name: 'Pronunciation attribution',
    })
    expect(region).toHaveTextContent('Wikimedia Commons')
    expect(screen.getByRole('link', { name: 'CC0-1.0' })).toHaveAttribute(
      'href',
      cc0ApiRecording.licenseUrl
    )

    // 2nd click: 404 from older API clears stale credit immediately and speaks once
    fireEvent.click(speaker)
    expect(screen.queryByRole('button', { name: 'Audio credit' })).toBeNull()
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0)
    })
    expect(speak).toHaveBeenCalledTimes(1)
    expect(speak.mock.calls[0][0].text).toBe('dog’s')
    expect(screen.queryByRole('button', { name: 'Audio credit' })).toBeNull()

    // 3rd click: deadline boundary at 1499ms vs 1500ms aborts fetch signal
    await clickSpeakerAndCaptureCalls(fetchMock)
    const thirdSignal = fetchMock.mock.calls.at(-1)![1].signal as AbortSignal
    expect(thirdSignal.aborted).toBe(false)
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1499)
    })
    expect(thirdSignal.aborted).toBe(false)
    expect(speak).toHaveBeenCalledTimes(1)

    await act(async () => {
      await jest.advanceTimersByTimeAsync(1)
    })
    expect(thirdSignal.aborted).toBe(true)
    expect(speak).toHaveBeenCalledTimes(2)
    expect(speak.mock.calls[1][0].text).toBe('dog’s')

    // Late resolution after timeout publishes neither audio nor credit
    pendingThird.resolve(
      jsonResponse({ status: 'available', recording: fullApiRecording })
    )
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500)
    })
    expect(playSpy).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Audio credit' })).toBeNull()
    consoleError.mockRestore()
  })

  it('cancels pending media start and falls back once at 1500ms when metadata resolves partway through the deadline', async () => {
    const pendingMetadata = createDeferred<MockFetchResponse>()
    const pendingPlay = createDeferred<void>()
    playSpy.mockReturnValueOnce(pendingPlay.promise)

    mockDictionaryDogLookup(fetchMock, () => pendingMetadata.promise)

    renderLookupPage()
    await submitAndFlush('dog’s')

    await clickSpeakerAndCaptureCalls(fetchMock)

    // Metadata resolves partway through the shared 1500ms deadline, leaving media start pending.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(600)
    })
    pendingMetadata.resolve(
      jsonResponse({ status: 'available', recording: fullApiRecording })
    )
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0)
    })

    expect(playSpy).toHaveBeenCalledTimes(1)
    const audio = playSpy.mock.contexts[0] as HTMLAudioElement
    expect(audio.src).toBe(fullApiRecording.url)
    expect(pauseSpy).not.toHaveBeenCalled()
    expect(loadSpy).not.toHaveBeenCalled()
    expect(speak).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Audio credit' })).toBeNull()

    // Still pending at 1499ms total (899ms after metadata resolved).
    await act(async () => {
      await jest.advanceTimersByTimeAsync(899)
    })
    expect(pauseSpy).not.toHaveBeenCalled()
    expect(loadSpy).not.toHaveBeenCalled()
    expect(speak).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Audio credit' })).toBeNull()

    // At 1500ms total, playback is canceled and browser speech speaks dog’s once.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1)
    })
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(loadSpy).toHaveBeenCalledTimes(1)
    expect(audio.getAttribute('src')).toBeNull()
    expect(speak).toHaveBeenCalledTimes(1)
    expect(speak.mock.calls[0][0].text).toBe('dog’s')
    expect(screen.queryByRole('button', { name: 'Audio credit' })).toBeNull()

    // Resolving media start late keeps credit absent and does not speak again.
    pendingPlay.resolve(undefined)
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500)
    })
    expect(speak).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Audio credit' })).toBeNull()
  })
})
