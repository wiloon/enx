// #1866: Read anyway under the popup's not-english error, in the signed-in
// body and on the anonymous reader's sign-in card.

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

let mockSignedIn = false

jest.mock('@/config/env')
jest.mock('@/lib/enableLearningMode', () => ({
  disableLearningModeOnTab: jest.fn(),
  enableLearningModeOnTab: jest.fn(),
  getLearningModeStatusOnTab: jest.fn(async () => ({ status: 'off' })),
  getArticleChoiceOnTab: jest.fn(async () => ({ success: true })),
}))
jest.mock('@/lib/auth/selectPopupAuth', () => {
  /* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factory */
  const { createElement } = require('react') as typeof import('react')
  const { AuthContext } =
    require('@/lib/auth/context') as typeof import('@/lib/auth/context')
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
          signOut: async () => {},
        },
      },
      children
    )
  return { selectPopupAuth: () => ({ Provider }) }
})

import {
  enableLearningModeOnTab,
  getLearningModeStatusOnTab,
} from '@/lib/enableLearningMode'
import Popup from '../Popup'

const enable = enableLearningModeOnTab as jest.Mock
const status = getLearningModeStatusOnTab as jest.Mock
const NOT_ENGLISH =
  "This article isn't in English, so Catglish leaves it as it is."
const URL = 'https://example.com/story'
const refused = {
  success: false,
  reason: 'not-english',
  error: NOT_ENGLISH,
  documentToken: 'doc-1',
}

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  enable.mockReset()
  status.mockReset()
  status.mockResolvedValue({ status: 'off' })
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    async (message: { type?: string }) =>
      message.type === 'learningAccess' ? { access: 'anonymous' } : undefined
  )
  const quiet: [jest.Mock, unknown][] = [
    [chrome.commands.getAll as jest.Mock, []],
    [chrome.storage.local.get as jest.Mock, {}],
  ]
  quiet.forEach(([fn, value]) => fn.mockResolvedValue(value))
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([{ id: 1, url: URL }])
  ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({ version: '1' })
})

const readWithCatglish = () =>
  screen.findByRole('button', { name: 'Read with Catglish' })

const enableFromPopup = async () => {
  fireEvent.click(await readWithCatglish())
  await screen.findByText(NOT_ENGLISH)
}

describe.each([
  ['the anonymous sign-in card', false],
  ['the signed-in body', true],
])('on %s', (_name, signedIn) => {
  beforeEach(() => {
    mockSignedIn = signedIn
  })

  it('shows Read anyway under the not-english error only', async () => {
    enable.mockResolvedValueOnce(refused)
    render(<Popup />)
    await enableFromPopup()

    expect(
      await screen.findByRole('button', { name: 'Read anyway' })
    ).toBeInTheDocument()

    enable.mockResolvedValueOnce({
      success: false,
      reason: 'no-words',
      error: 'No English words to highlight were found on this page.',
    })
    fireEvent.click(await readWithCatglish())
    await screen.findByText(/No English words/)
    expect(
      screen.queryByRole('button', { name: 'Read anyway' })
    ).not.toBeInTheDocument()
  })

  it('retries with the bypass and the token, and a success clears the error', async () => {
    enable
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce({ success: true })
    render(<Popup />)
    await enableFromPopup()

    status.mockResolvedValue({ status: 'ready' })
    fireEvent.click(await screen.findByRole('button', { name: 'Read anyway' }))

    await waitFor(() =>
      expect(enable).toHaveBeenLastCalledWith(1, { documentToken: 'doc-1' })
    )
    // The success re-reads the tab's status: the card now shows learning on.
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Read with Catglish' })
      ).not.toBeInTheDocument()
    )
    await waitFor(() =>
      expect(screen.queryByText(NOT_ENGLISH)).not.toBeInTheDocument()
    )
    expect(
      screen.queryByRole('button', { name: 'Read anyway' })
    ).not.toBeInTheDocument()
  })

  it('sends no bypass once the tab shows another URL, and shows that run’s outcome', async () => {
    enable.mockResolvedValueOnce(refused).mockResolvedValueOnce({
      success: false,
      reason: 'no-words',
      error: 'No English words to highlight were found on this page.',
    })
    render(<Popup />)
    await enableFromPopup()
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 1, url: 'https://example.com/other' },
    ])

    fireEvent.click(await screen.findByRole('button', { name: 'Read anyway' }))

    await screen.findByText(/No English words/)
    expect(enable).toHaveBeenLastCalledWith(1, undefined)
    expect(
      screen.queryByRole('button', { name: 'Read anyway' })
    ).not.toBeInTheDocument()
  })
})
