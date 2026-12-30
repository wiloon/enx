import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

let mockSignedIn = false

jest.mock('@/config/env')
jest.mock('@/lib/auth/selectPopupAuth', () => {
  /* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factory */
  const { createElement } = require('react') as typeof import('react')
  const { AuthContext } =
    require('@/lib/auth/context') as typeof import('@/lib/auth/context')
  const { fakePopupActions } =
    require('@/test/fakePopupAuthHarness') as typeof import('@/test/fakePopupAuthHarness')
  /* eslint-enable @typescript-eslint/no-require-imports */
  const Provider = ({ children }: { children: ReactNode }) =>
    createElement(
      AuthContext.Provider,
      {
        value: {
          isLoaded: true,
          isSignedIn: mockSignedIn,
          user: mockSignedIn
            ? { id: 'u1', fullName: 'Ada', primaryEmail: 'ada@example.com' }
            : null,
          sessionId: null,
          ...fakePopupActions,
        },
      },
      children
    )
  return { selectPopupAuth: () => ({ Provider }) }
})

import Popup from '../Popup'
import {
  captureLearningModeAction,
  observeLearningMode,
  type ActivationEvidence,
} from '@/lib/learningModeActivation'
import type { EnxRunResponse } from '@/lib/enableLearningMode'
import { activationTop, popupActivationWorker } from '@/test/activationFixture'
import { deferred } from '@/test/deferred'
import { noReceiverError } from '@/test/frameMessaging'

const send = () => chrome.tabs.sendMessage as jest.Mock
let worker: ReturnType<typeof popupActivationWorker>['worker']
let activationState: ReturnType<typeof popupActivationWorker>['state']
let heldRun: Promise<typeof enableReply> | undefined
let heldStatus: Promise<{ status: { status: 'ready' | 'off' } }> | undefined
let stopPage: () => Promise<{ success: boolean; evidence?: ActivationEvidence }>
const enableRequests = () =>
  send()
    .mock.calls.map(([, request]) => request)
    .filter(request => ['enxRun', 'activateLearningMode'].includes(request.action))
const statusRequests = () =>
  send().mock.calls.filter(([, request]) => request.action === 'getLearningModeStatus')
const learningModeTabQueries = () =>
  jest
    .mocked(chrome.tabs.query)
    .mock.calls.filter(([query]) => query?.lastFocusedWindow === true)
const activationMessages = () =>
  jest
    .mocked(chrome.runtime.sendMessage)
    .mock.calls.map(([message]) => message)
    .filter(message => message?.type === 'learningModeActivation')

let enableReply: Omit<EnxRunResponse, 'reason'> & {
  reason?: string
  documentToken?: string
}

beforeEach(() => {
  const fixture = popupActivationWorker()
  worker = fixture.worker
  activationState = fixture.state
  heldRun = undefined
  heldStatus = undefined
  stopPage = async () => activationState.stop()
  send()
    .mockReset()
    .mockImplementation(async (_tab, request) => {
      switch (request.action) {
        case 'enxRun':
        case 'activateLearningMode':
          return heldRun ?? enableReply
        case 'validateEnxRun':
          return { currentness: 'current' }
        case 'getLearningModeStatus':
          return heldStatus ?? { status: { status: 'off' } }
        case 'enxStop':
          return stopPage()
        case 'getArticleChoice':
          return { success: true, available: true, choice: { source: 'your-choice' } }
        case 'useAutomaticArticle':
          return { success: true }
      }
    })
  ;(chrome.runtime.sendMessage as jest.Mock)
    .mockClear()
    .mockImplementation(async message => {
      if (message.type === 'learningModeActivation') {
        return fixture.handle(message)
      }
      if (message.type === 'learningAccess') return { access: 'anonymous' }
    })
  const quiet: [jest.Mock, unknown][] = [
    [chrome.commands.getAll as jest.Mock, []],
    [chrome.storage.local.get as jest.Mock, {}],
  ]
  quiet.forEach(([fn, value]) => fn.mockResolvedValue(value))
  ;(chrome.tabs.query as jest.Mock).mockReset().mockResolvedValue([
    { id: 1, url: 'https://example.com/story' },
  ])
  ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({ version: '1' })
})

const readWithCatglish = () =>
  screen.findByRole('button', { name: 'Read with Catglish' })

describe.each([
  ['the anonymous sign-in card', false],
  ['the signed-in body', true],
])('on %s', (_name, signedIn) => {
  beforeEach(() => {
    mockSignedIn = signedIn
  })

  it.each([
    {
      reason: 'not-english',
      error: "This article isn't in English, so Catglish leaves it as it is.",
      documentToken: 'doc-1',
      message: 'Refresh this page and try turning on Catglish again.',
      reportable: false,
    },
    {
      reason: 'no-words',
      error: 'No English words to highlight were found on this page.',
      message: 'No readable text was found on this page.',
      reportable: true,
    },
  ])(
    'shows updated copy for $reason and leaves learning mode off',
    async ({ message, reportable, ...reply }) => {
      enableReply = { success: false, ...reply }
      render(<Popup />)
      fireEvent.click(await readWithCatglish())

      expect(await screen.findByText(message)).toBeInTheDocument()
      expect(screen.queryByText(reply.error)).not.toBeInTheDocument()
      expect(await readWithCatglish()).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Read anyway' })).toBeNull()
      expect(
        Boolean(screen.queryByRole('button', { name: 'Send report' }))
      ).toBe(signedIn && reportable)
      expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'submitPageReport' })
      )
      expect(enableRequests()).toHaveLength(1)
    }
  )

  it.each([false, true])('clears a failed enable when the next attempt succeeds (selected=%s)', async selected => {
    const error = selected
      ? "Catglish couldn't find any readable text on this page. This page layout isn't supported yet."
      : 'The tab could not finish the request.'
    enableReply = selected
      ? { success: false, reason: 'no-article-node', error, attemptId: 'missing', selectedStatus: { status: 'off' } }
      : { success: false, reason: 'error', error }
    render(<Popup />)
    fireEvent.click(await readWithCatglish())
    expect(await screen.findByText(error)).toBeInTheDocument()
    expect(await readWithCatglish()).toBeEnabled()

    enableReply = selected
      ? { success: true, attemptId: 'selected', selectedStatus: { status: 'ready' } }
      : { success: true }
    fireEvent.click(await readWithCatglish())
    const turnOff = await screen.findByRole('button', { name: 'Turn off' })
    expect(turnOff).toBeEnabled()
    expect(screen.queryByText(error)).toBeNull()
    expect(enableRequests()).toHaveLength(2)
    expect(enableRequests()[1]).toMatchObject({ selectedTopDocumentId: activationTop.documentId })
    heldStatus = Promise.resolve({ status: { status: 'ready' } })
    await act(async () => fireEvent.click(turnOff))
    expect(screen.getByRole('button', { name: 'Read with Catglish' })).toBeEnabled()
    expect(send()).toHaveBeenCalledWith(
      1, expect.objectContaining({ action: 'enxStop', approval: expect.any(Object) }),
      { documentId: activationTop.documentId }
    )
  })

  it.each(['newer activation', 'disable', 'navigation'] as const)(
    'releases only its busy card and suppresses a late failure after %s',
    async interruption => {
      const run = deferred<typeof enableReply>()
      heldRun = run.promise.then(reply => {
        if (interruption === 'navigation') throw new Error('Late failure')
        return reply
      })
      render(<Popup />)
      fireEvent.click(await readWithCatglish())
      await act(async () => {})
      expect(enableRequests()).toHaveLength(1)
      if (interruption === 'navigation') worker.invalidateTab(1)
      else if (interruption === 'disable') {
        await observeLearningMode({ tabId: 1 }).stop()
      } else {
        await worker.handle({ type: 'learningModeActivation', id: 'new', operation: 'capture', origin: { tabId: 1 } })
      }
      await act(async () => run.resolve({ success: false, reason: 'error', error: 'Late failure' }))
      expect(await readWithCatglish()).toBeEnabled()
      expect(screen.queryByText('Late failure')).toBeNull()
      expect(screen.queryByText('Something went wrong while processing this page.')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Send report' })).toBeNull()
    }
  )

  it('keeps Turn off available after a current stop fails', async () => {
    enableReply = { success: true }
    stopPage = async () => { throw new Error('The message port closed') }
    render(<Popup />)
    fireEvent.click(await readWithCatglish())
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))

    expect(await screen.findByText("Couldn't turn off Catglish on this page"))
      .toBeVisible()
    expect(screen.getByRole('button', { name: 'Turn off' })).toBeEnabled()
  })

  it('returns to Read with Catglish without an error when the stop receiver is absent', async () => {
    enableReply = { success: true }
    stopPage = async () => { throw new Error('Receiving end does not exist') }
    render(<Popup />)
    fireEvent.click(await readWithCatglish())
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))

    expect(await readWithCatglish()).toBeEnabled()
    expect(screen.queryByText("Couldn't turn off Catglish on this page")).toBeNull()
  })

  it.each([
    ['invalidated', 'ready'],
    ['rejected', 'ready'],
    ['content owner', 'ready'],
    ['same-document navigation', 'off'],
  ] as const)(
    'releases Turning off and refreshes status after a held stop is %s',
    async (outcome, refreshedStatus) => {
      enableReply = { success: true }
      const stop = deferred<{ success: boolean; evidence?: ActivationEvidence }>()
      let stopReply: { success: true; evidence: ActivationEvidence } | undefined
      stopPage = () => {
        stopReply = activationState.stop()
        return stop.promise
      }
      render(<Popup />)
      fireEvent.click(await readWithCatglish())
      const turnOff = await screen.findByRole('button', { name: 'Turn off' })
      await act(async () => fireEvent.click(turnOff))
      expect(screen.getByRole('button', { name: 'Turning off…' })).toBeDisabled()
      expect(send().mock.calls.some(([, request]) => request.action === 'enxStop')).toBe(true)

      const statusCallsBefore = statusRequests().length
      heldStatus = Promise.resolve({ status: { status: refreshedStatus } })
      if (outcome === 'invalidated') worker.invalidateTab(1)
      else if (outcome === 'content owner') activationState.advanceOwner()
      else if (outcome === 'same-document navigation') activationState.advanceNavigation()

      await act(async () =>
        stop.resolve(outcome === 'rejected' ? { success: false } : stopReply!)
      )

      expect(statusRequests()).toHaveLength(statusCallsBefore + 1)
      expect(screen.queryByRole('button', { name: 'Turning off…' })).toBeNull()
      expect(
        screen.getByRole('button', {
          name: refreshedStatus === 'off' ? 'Read with Catglish' : 'Turn off',
        })
      ).toBeEnabled()
      expect(screen.queryByText("Couldn't turn off Catglish on this page")).toBeNull()
    }
  )

  it.each(['confirmation', 'failure'] as const)(
    'refreshes status when a newer tab lookup makes the stop %s probe stale',
    async outcome => {
      enableReply = { success: true }
      const observed = deferred<ReturnType<typeof activationState.top>>()
      const probe = deferred<chrome.scripting.InjectionResult[]>()
      stopPage = async () => {
        jest.mocked(chrome.scripting.executeScript).mockImplementationOnce(() => {
          observed.resolve(activationState.top())
          return probe.promise
        })
        if (outcome === 'failure') throw new Error('The message port closed')
        return activationState.stop()
      }
      render(<Popup />)
      fireEvent.click(await readWithCatglish())
      fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
      const snapshot = await observed.promise

      const lookup = deferred<chrome.tabs.Tab[]>()
      jest.mocked(chrome.tabs.query).mockReturnValueOnce(lookup.promise)
      const newer = captureLearningModeAction()
      await act(async () => probe.resolve([snapshot]))
      expect(screen.getByRole('button', { name: 'Turning off…' })).toBeDisabled()

      const statusCallsBefore = statusRequests().length
      activationState.advanceOwner()
      heldStatus = Promise.resolve({ status: { status: 'ready' } })
      await act(async () => {
        lookup.resolve([{ id: 2 } as chrome.tabs.Tab])
        await newer.discovery
      })

      expect(statusRequests()).toHaveLength(statusCallsBefore + 1)
      expect(screen.getByRole('button', { name: 'Turn off' })).toBeEnabled()
      expect(screen.queryByText("Couldn't turn off Catglish on this page")).toBeNull()
    }
  )

  it.each([true, false])('shows a safe failure when discovery is denied: %s', async restricted => {
    if (restricted) {
      jest.mocked(chrome.scripting.executeScript).mockRejectedValue(new Error('Restricted page'))
    } else {
      heldRun = Promise.reject(new Error('Message port closed'))
      void heldRun.catch(() => {})
    }
    render(<Popup />)
    fireEvent.click(await readWithCatglish())
    await screen.findByText(restricted
      ? "Catglish can't run on this page."
      : 'Something went wrong while processing this page.')
    expect(Boolean(screen.queryByRole('button', { name: 'Send report' })))
      .toBe(signedIn && !restricted)
  })
})

it('shows the blocked-page message without offering a report after verified discovery', async () => {
  mockSignedIn = true
  heldRun = Promise.reject(noReceiverError())
  void heldRun.catch(() => {})
  jest.mocked(chrome.scripting.executeScript).mockImplementation(async request => {
    if (request.target.documentIds) throw new Error('Cannot inject into this document')
    return [activationTop]
  })

  render(<Popup />)
  fireEvent.click(await readWithCatglish())

  expect(await screen.findByText("Catglish can't run on this page.")).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Send report' })).toBeNull()
  expect(await readWithCatglish()).toBeEnabled()
})

it.each([
  ['initial', 'newer action'],
  ['automatic', 'newer action'],
  ['initial', 'disable'],
  ['automatic', 'SPA navigation'],
])('drops a late %s status after %s', async (source, interruption) => {
  mockSignedIn = true
  const status = deferred<Awaited<NonNullable<typeof heldStatus>>>()
  if (source === 'initial') heldStatus = status.promise
  render(<Popup />)
  if (source === 'automatic') {
    const button = await screen.findByRole('button', { name: 'Use automatic' })
    heldStatus = status.promise
    await act(async () => fireEvent.click(button))
  }
  await act(async () => {})
  expect(send().mock.calls.filter(([, request]) => request.action === 'getLearningModeStatus'))
    .toHaveLength(source === 'initial' ? 1 : 2)
  if (interruption === 'newer action') {
    enableReply = { success: false, error: 'Winning error' }
    fireEvent.click(await readWithCatglish())
    await screen.findByText('Winning error')
  } else if (interruption === 'disable') {
    await observeLearningMode({ tabId: 1 }).stop()
  } else {
    jest.mocked(chrome.scripting.executeScript).mockResolvedValue([{
      ...activationTop, result: { activation: { ...activationTop.result.activation, navigation: 1 } },
    }])
  }
  await act(async () => status.resolve({ status: { status: 'ready' } }))
  expect(await readWithCatglish()).toBeEnabled()
  if (interruption === 'newer action') expect(screen.getByText('Winning error')).toBeVisible()
})

it.each(['reopened popup', 'invalidated attempt'])('drops late success after %s', async scenario => {
  mockSignedIn = true
  const run = deferred<typeof enableReply>()
  heldRun = run.promise
  const view = render(<Popup />)
  fireEvent.click(await readWithCatglish())
  await act(async () => {})
  if (scenario === 'reopened popup') {
    view.unmount()
    render(<Popup />)
  } else {
    send().mockResolvedValueOnce({ currentness: 'superseded' })
  }
  await act(async () => run.resolve({ success: true }))
  expect(await readWithCatglish()).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull()
  if (scenario === 'reopened popup') {
    expect(send().mock.calls.filter(([, request]) => request.action === 'activateLearningMode'))
      .toEqual([[1, expect.objectContaining({ selectedTopDocumentId: 'original' }), { documentId: 'original' }]])
    expect(send().mock.calls.some(([, request]) => request.action === 'cancelSelectedStartup')).toBe(false)
    expect(send().mock.calls.some(([, request]) => request.action === 'validateEnxRun')).toBe(false)
  }
})

describe('popup opening tab and publication controls', () => {
  const deferOpeningTabLookup = () => {
    const lookup = deferred<chrome.tabs.Tab[]>()
    jest
      .mocked(chrome.tabs.query)
      .mockImplementation(async query =>
        query?.lastFocusedWindow ? lookup.promise : [{ id: 1, windowId: 2 } as chrome.tabs.Tab]
      )
    return lookup
  }

  it.each([
    ['anonymous', false],
    ['signed-in', true],
  ] as const)(
    'queries the active tab once and reuses explicit tab and window across status, enable and stop (%s)',
    async (_name, signedIn) => {
      mockSignedIn = signedIn
      enableReply = { success: true }
      jest.mocked(chrome.tabs.query).mockResolvedValue([
        { id: 1, windowId: 2, url: 'https://example.com/story' } as chrome.tabs.Tab,
      ])

      render(<Popup />)
      fireEvent.click(await readWithCatglish())
      fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
      expect(await readWithCatglish()).toBeEnabled()

      expect(learningModeTabQueries()).toHaveLength(1)
      const actions = activationMessages().filter(
        message => message.operation === 'capture' || message.operation === 'observe'
      )
      expect(actions.length).toBeGreaterThanOrEqual(3)
      for (const message of actions) {
        expect(message.origin).toMatchObject({ tabId: 1, windowId: 2, source: 'popup' })
      }
    }
  )

  it('keeps the opening tab across an auth transition without querying again', async () => {
    mockSignedIn = false
    enableReply = { success: true }
    jest.mocked(chrome.tabs.query).mockResolvedValue([
      { id: 1, windowId: 2, url: 'https://example.com/story' } as chrome.tabs.Tab,
    ])

    const view = render(<Popup />)
    await readWithCatglish()
    expect(learningModeTabQueries()).toHaveLength(1)

    mockSignedIn = true
    view.rerender(<Popup />)
    fireEvent.click(await readWithCatglish())
    expect(await screen.findByRole('button', { name: 'Turn off' })).toBeEnabled()
    expect(learningModeTabQueries()).toHaveLength(1)
  })

  it.each(['unchanged', 'switched'] as const)(
    'awaits the opening tab for an early click when focus is %s',
    async focus => {
      mockSignedIn = true
      enableReply = { success: true }
      const lookup = deferOpeningTabLookup()

      render(<Popup />)
      fireEvent.click(await readWithCatglish())
      expect(screen.getByRole('button', { name: 'Enabling…' })).toBeDisabled()
      expect(enableRequests()).toHaveLength(0)

      if (focus === 'switched') worker.tabActivated(8, 2)
      await act(async () => {
        lookup.resolve([{ id: 1, windowId: 2 } as chrome.tabs.Tab])
      })

      expect(await screen.findByRole('button', { name: 'Turn off' })).toBeEnabled()
      expect(learningModeTabQueries()).toHaveLength(1)
      expect(enableRequests()).toHaveLength(1)
      expect(send()).toHaveBeenCalledWith(
        1, expect.objectContaining({ action: 'activateLearningMode' }), expect.anything()
      )
    }
  )

  it.each(['failed', 'empty'] as const)(
    'does not dispatch or re-query when the opening lookup ends in %s',
    async interruption => {
      mockSignedIn = true
      enableReply = { success: true }
      const lookup = deferred<chrome.tabs.Tab[]>()
      jest.mocked(chrome.tabs.query).mockImplementation(async query => {
        if (!query?.lastFocusedWindow) return [{ id: 1, windowId: 2 } as chrome.tabs.Tab]
        if (interruption === 'failed') {
          await lookup.promise
          throw new Error('tabs unavailable')
        }
        return lookup.promise
      })

      render(<Popup />)
      fireEvent.click(await readWithCatglish())
      await act(async () => {
        lookup.resolve([])
      })

      expect(await readWithCatglish()).toBeEnabled()
      fireEvent.click(screen.getByRole('button', { name: 'Read with Catglish' }))
      await act(async () => {})

      expect(learningModeTabQueries()).toHaveLength(1)
      expect(enableRequests()).toHaveLength(0)
    }
  )

  it.each(['closed', 'replaced'] as const)(
    'prevents a waiting click from dispatching when the popup is %s before resolution',
    async mode => {
      mockSignedIn = true
      enableReply = { success: true }
      const firstLookup = deferred<chrome.tabs.Tab[]>()
      const secondLookup = deferred<chrome.tabs.Tab[]>()
      let calls = 0
      jest.mocked(chrome.tabs.query).mockImplementation(async query => {
        if (!query?.lastFocusedWindow) return [{ id: 1, windowId: 2 } as chrome.tabs.Tab]
        calls += 1
        return calls === 1 ? firstLookup.promise : secondLookup.promise
      })

      const view = render(<Popup />)
      fireEvent.click(await readWithCatglish())
      expect(enableRequests()).toHaveLength(0)

      view.unmount()
      if (mode === 'replaced') render(<Popup />)

      await act(async () => {
        firstLookup.resolve([{ id: 1, windowId: 2 } as chrome.tabs.Tab])
      })
      expect(activationMessages()).toHaveLength(0)

      if (mode === 'replaced') {
        await act(async () => {
          secondLookup.resolve([{ id: 1, windowId: 2 } as chrome.tabs.Tab])
        })
        expect(await readWithCatglish()).toBeEnabled()
        expect(enableRequests()).toHaveLength(0)
      }
    }
  )

  it.each(['stale', 'unchanged'] as const)(
    'handles deferred initial status with %s evidence before publication',
    async mode => {
      mockSignedIn = true
      const status = deferred<{ status: { status: 'ready' | 'off' } }>()
      heldStatus = status.promise

      render(<Popup />)
      await act(async () => {})
      if (mode === 'stale') activationState.advanceOwner()

      await act(async () => {
        status.resolve({ status: { status: 'ready' } })
      })

      if (mode === 'stale') {
        expect(screen.getByRole('button', { name: 'Read with Catglish' })).toBeEnabled()
        expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull()
      } else {
        expect(screen.getByRole('button', { name: 'Turn off' })).toBeEnabled()
      }
    }
  )

  it.each([
    ['success', 'stale'],
    ['success', 'unchanged'],
    ['failure', 'stale'],
    ['failure', 'unchanged'],
  ] as const)(
    'handles deferred %s completion with %s evidence before publication',
    async (outcome, mode) => {
      mockSignedIn = true
      const run = deferred<typeof enableReply>()
      heldRun = run.promise

      render(<Popup />)
      fireEvent.click(await readWithCatglish())
      await act(async () => {})
      if (mode === 'stale') {
        activationState.advanceNavigation()
      }

      await act(async () => {
        run.resolve(
          outcome === 'success'
            ? { success: true }
            : { success: false, reason: 'no-words', error: 'No readable text was found on this page.' }
        )
      })

      if (mode === 'stale') {
        expect(screen.getByRole('button', { name: 'Read with Catglish' })).toBeEnabled()
        expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull()
        expect(screen.queryByText('No readable text was found on this page.')).toBeNull()
        expect(screen.queryByRole('button', { name: 'Send report' })).toBeNull()
      } else if (outcome === 'success') {
        expect(screen.getByRole('button', { name: 'Turn off' })).toBeEnabled()
      } else {
        expect(screen.getByText('No readable text was found on this page.')).toBeVisible()
        expect(screen.getByRole('button', { name: 'Send report' })).toBeVisible()
      }
    }
  )
})
