import { fireEvent, render, screen } from '@testing-library/react'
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

const send = () => chrome.tabs.sendMessage as jest.Mock
const enableRequests = () =>
  send()
    .mock.calls.map(([, request]) => request)
    .filter(request => request.action === 'enxRun')

let enableReply: {
  success: boolean
  reason?: string
  error?: string
  documentToken?: string
}

beforeEach(() => {
  send()
    .mockReset()
    .mockImplementation(async (_tab, request) => {
      switch (request.action) {
        case 'enxRun':
          return enableReply
        case 'getLearningModeStatus':
          return { status: { status: 'off' } }
        case 'getArticleChoice':
          return { success: true, available: false }
      }
    })
  ;(chrome.runtime.sendMessage as jest.Mock)
    .mockClear()
    .mockImplementation(async (message: { type?: string }) =>
      message.type === 'learningAccess' ? { access: 'anonymous' } : undefined
    )
  const quiet: [jest.Mock, unknown][] = [
    [chrome.commands.getAll as jest.Mock, []],
    [chrome.storage.local.get as jest.Mock, {}],
  ]
  quiet.forEach(([fn, value]) => fn.mockResolvedValue(value))
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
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
      expect(enableRequests()).toEqual([{ action: 'enxRun' }])
    }
  )

  it('shows an ordinary failure and clears it when the next enable succeeds', async () => {
    const error = 'The tab could not finish the request.'
    enableReply = { success: false, reason: 'error', error }
    render(<Popup />)
    fireEvent.click(await readWithCatglish())
    expect(await screen.findByText(error)).toBeInTheDocument()
    expect(await readWithCatglish()).toBeEnabled()

    enableReply = { success: true }
    fireEvent.click(await readWithCatglish())
    expect(
      await screen.findByRole('button', { name: 'Turn off' })
    ).toBeEnabled()
    expect(screen.queryByText(error)).toBeNull()
    expect(enableRequests()).toEqual([
      { action: 'enxRun' },
      { action: 'enxRun' },
    ])
  })
})
