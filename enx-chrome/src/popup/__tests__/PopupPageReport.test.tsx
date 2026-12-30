// ADR-010 Decision 8: after a failure on a page Catglish could not read, the
// popup offers to report the page, and sends only when the user says so.

import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { deferred } from '@/test/deferred'

const PAGE_URL = 'https://example.com/article'

jest.mock('@/config/env', () => ({
  config: {
    apiBaseUrl: 'http://localhost:8090',
    frontendBaseUrl: 'http://localhost:3000',
    auth: {
      provider: 'clerk',
      publishableKey: 'pk_test_x',
      syncHost: 'https://clerk.localhost.test',
    },
    uiOrigins: ['http://localhost:3000'],
    rssxOrigins: [],
    environment: 'test',
    buildCommit: 'abc',
    builtAt: '2026-01-01T00:00:00.000Z',
  },
}))

jest.mock('@/components/ArticleChoiceControl', () => () => null)
jest.mock('@/components/DebugPanel', () => () => null)
jest.mock('@/components/PopupStatsSection', () => () => null)
// The popup's body is SendFeedback's children.
jest.mock('@/components/SendFeedback', () => ({
  __esModule: true,
  default: function MockSendFeedback({ children }: { children: ReactNode }) {
    return <div>{children}</div>
  },
}))
jest.mock('@/hooks/useActiveTabSidePanel', () => ({
  useActiveTabSidePanel: () => ({ open: false, toggle: jest.fn() }),
}))
jest.mock('@/hooks/useAutoEnableSite', () => ({
  useAutoEnableSite: () => ({ site: null }),
}))
jest.mock('@/hooks/useSavedPage', () => ({
  useSavedPage: () => ({ tab: null, saved: null, busy: null }),
}))
jest.mock('@/lib/auth/selectPopupAuth', () => {
  /* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factory */
  const { FakeAuthProvider } =
    require('@/test/fakePopupAuthHarness') as typeof import('@/test/fakePopupAuthHarness')
  /* eslint-enable @typescript-eslint/no-require-imports */
  return { selectPopupAuth: () => ({ Provider: FakeAuthProvider }) }
})

import Popup from '../Popup'
import { popupActivationWorker } from '@/test/activationFixture'

const sendReport = jest.fn()
const sendMessage = chrome.runtime.sendMessage as jest.Mock
let activationState: ReturnType<typeof popupActivationWorker>['state']

beforeEach(() => {
  const fixture = popupActivationWorker()
  activationState = fixture.state
  const { handle } = fixture
  sendMessage.mockReset().mockImplementation(message => message.type === 'learningModeActivation'
    ? handle(message)
    : sendReport(message))
  sendReport.mockReset()
  jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, request) =>
    request.action === 'validateEnxRun' ? { currentness: 'current' } : {
      success: false, reason: 'no-article-node', adapter: 'generic',
    }
  )
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.storage.local.set as jest.Mock).mockResolvedValue(undefined)
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
    { id: 1, url: PAGE_URL, title: 'An article' },
  ])
  ;(chrome.commands.getAll as jest.Mock).mockResolvedValue([])
  ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
    version: '0.0.0',
  })
})

const failToEnable = async () => {
  render(<Popup />)
  fireEvent.click(
    await screen.findByRole('button', { name: /Read with Catglish/ })
  )
  return screen.findByRole('button', { name: 'Send report' })
}

const reportsSent = () =>
  sendMessage.mock.calls.filter(
    ([message]) => (message as { type?: string }).type === 'submitPageReport'
  )

const expectSingleReportSent = () => {
  expect(reportsSent()).toEqual([
    [
      {
        type: 'submitPageReport',
        pageReport: {
          url: PAGE_URL,
          reason: 'no-article-node',
          adapter: 'generic',
        },
      },
    ],
  ])
}

it('sends nothing until the user presses Send report', async () => {
  await failToEnable()

  expect(reportsSent()).toHaveLength(0)
})

it('sends the page address, the failure and the adapter to the background', async () => {
  sendReport.mockResolvedValue({ success: true })

  fireEvent.click(await failToEnable())

  expect(await screen.findByText(/report sent/)).toBeInTheDocument()
  expectSingleReportSent()
})

it('says the report was not sent when the background cannot be reached', async () => {
  sendReport.mockRejectedValue(new Error('Could not establish connection.'))

  fireEvent.click(await failToEnable())

  expect(
    await screen.findByText("Couldn't send the report. Try again in a moment.")
  ).toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Send report' })
  ).toBeInTheDocument()
})

it('offers the sanitized top-frame probe URL even when tabs.query omits url', async () => {
  sendReport.mockResolvedValue({ success: true })
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([{ id: 1 }])
  jest.mocked(chrome.scripting.executeScript).mockImplementation(async () => [
    {
      ...activationState.top(),
      result: {
        ...activationState.top().result,
        url: `${PAGE_URL}?token=secret#section`,
      },
    },
  ])

  fireEvent.click(await failToEnable())

  expect(await screen.findByText(/report sent/)).toBeInTheDocument()
  expectSingleReportSent()
})

it('offers and sends no report for a stale failure', async () => {
  const held = deferred<{ success: false; reason: string; adapter: string }>()
  jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, request) => {
    if (request.action === 'validateEnxRun') return { currentness: 'current' }
    if (request.action === 'getLearningModeStatus') return { status: { status: 'off' } }
    return held.promise
  })

  render(<Popup />)
  fireEvent.click(
    await screen.findByRole('button', { name: /Read with Catglish/ })
  )
  await act(async () => {})
  activationState.advanceNavigation()

  await act(async () => {
    held.resolve({
      success: false,
      reason: 'no-article-node',
      adapter: 'generic',
    })
  })

  expect(
    await screen.findByRole('button', { name: /Read with Catglish/ })
  ).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Send report' })).toBeNull()
  expect(reportsSent()).toHaveLength(0)
})
