// ADR-095: the popup in a browser that never signed in.

import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { deferred } from '@/test/deferred'

jest.mock('@/config/env')
jest.mock('@/lib/enableLearningMode', () => ({
  disableLearningModeOnTab: jest.fn(),
  enableLearningModeOnTab: jest.fn(async () => ({
    success: false,
    error: "Couldn't turn on Catglish",
  })),
  getLearningModeStatusOnTab: jest.fn(async () => 'off'),
}))
jest.mock('@/lib/auth/selectPopupAuth', () => {
  /* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factory */
  const { createElement } = require('react') as typeof import('react')
  const { AuthContext } =
    require('@/lib/auth/context') as typeof import('@/lib/auth/context')
  const { fakePopupActions } =
    require('@/test/fakePopupAuthHarness') as typeof import('@/test/fakePopupAuthHarness')
  /* eslint-enable @typescript-eslint/no-require-imports */
  const value = {
    isLoaded: true,
    isSignedIn: false,
    user: null,
    sessionId: null,
    ...fakePopupActions,
  }
  const Provider = ({ children }: { children: ReactNode }) =>
    createElement(AuthContext.Provider, { value }, children)
  return { selectPopupAuth: () => ({ Provider }) }
})

import Popup from '../Popup'
import { getLearningModeStatusOnTab } from '@/lib/enableLearningMode'

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    async (message: { type?: string }) =>
      message.type === 'learningAccess' ? { access: 'anonymous' } : undefined
  )
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([{ id: 1 }])
  ;(chrome.commands.getAll as jest.Mock).mockResolvedValue([])
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
    version: '0.0.0',
  })
})

it('shows a failed enable once', async () => {
  render(<Popup />)

  fireEvent.click(
    await screen.findByRole('button', { name: /Read with Catglish/ })
  )

  await screen.findAllByText("Couldn't turn on Catglish")
  expect(screen.getAllByText("Couldn't turn on Catglish")).toHaveLength(1)
})

it('asks the background which mode a signed-out browser reads in', async () => {
  render(<Popup />)

  await screen.findByRole('button', { name: /Read with Catglish/ })
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
    type: 'learningAccess',
  })
})

it.each([
  ['anonymous off', { access: 'anonymous' }, 'Unlock more features', true],
  ['anonymous on', { access: 'anonymous' }, 'Unlock more features', true],
  ['returning', { access: 'signed-out' }, 'Sign in to Catglish', false],
  ['missing reply', undefined, 'Sign in to Catglish', false],
  ['missing access', {}, 'Sign in to Catglish', false],
  ['rejected reply', new Error('offline'), 'Sign in to Catglish', false],
] as const)(
  'waits for %s learning access before showing sign-in',
  async (_case, reply, heading, anonymous) => {
    const held = deferred<void>()
    ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
      (message: { type?: string }) =>
        message.type === 'learningAccess'
          ? held.promise.then(() => {
              if (reply instanceof Error) throw reply
              return reply
            })
          : Promise.resolve(undefined)
    )
    if (_case === 'anonymous on') {
      jest.mocked(getLearningModeStatusOnTab).mockResolvedValueOnce({
        status: 'ready',
      })
    }
    render(<Popup />)

    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Sign in' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('region', {
        name: /Sign in to Catglish|Unlock more features/,
      })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Read with Catglish/ })
    ).not.toBeInTheDocument()

    await act(async () => held.resolve())
    expect(
      await screen.findByRole('heading', { name: heading })
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        anonymous
          ? 'Save words, track progress, and get AI explanations.'
          : 'Sign in to continue reading with Catglish.'
      )
    ).toBeInTheDocument()
    if (_case === 'anonymous on') {
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Catglish is on'
      )
    } else if (anonymous) {
      expect(
        await screen.findByRole('button', { name: /Read with Catglish/ })
      ).toBeInTheDocument()
    } else {
      expect(
        screen.queryByRole('button', { name: /Read with Catglish/ })
      ).not.toBeInTheDocument()
    }
  }
)
