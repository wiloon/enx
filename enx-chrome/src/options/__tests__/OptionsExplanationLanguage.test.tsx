import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Options from '@/options/Options'
import {
  PREFERENCES_CACHE_KEY,
  type PreferencesData,
  type PreferenceView,
} from '@/lib/serverPreferences'
import { sendMessageToBackground } from '@/services/api'
import { deferred } from '@/test/deferred'

jest.mock('@/config/env', () => ({
  config: {
    apiBaseUrl: 'https://enx-api.wiloon.lab',
    frontendBaseUrl: 'http://localhost:5173/app/',
    environment: 'homelab',
  },
}))
jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))

const send = sendMessageToBackground as jest.Mock
const writes = () =>
  send.mock.calls.map(([message]) => message).filter(message =>
    message.type === 'updatePreferences'
  )

const flag = { value: null, effective: false, editable: true }

const prefs = (language?: string, switchView?: PreferenceView): PreferencesData => ({
  aiWordFallback: flag,
  aiWordFallbackNoticeAck: flag,
  ...(switchView && { explanationLanguageSwitch: switchView }),
  ...(language
    ? {
        explanationLanguage: {
          value: language,
          effective: language,
          editable: true,
        },
      }
    : {}),
})
const reply = (data: PreferencesData) => ({ success: true, data })
const unavailable = { success: false, error: 'HTTP 500' }

const server = (read: unknown, save: unknown = read) =>
  send.mockImplementation(async ({ type }) =>
    type === 'learningAccess' ? { access: 'signed-in', subject: 'user-a' } :
      type === 'updatePreferences' ? save : read
  )

const cache = (data: PreferencesData) =>
  jest.mocked(chrome.storage.local.get).mockResolvedValue({
    [PREFERENCES_CACHE_KEY]: { owner: 'user-a', data },
  })

const switchLabel = 'Show explanation language switches'
const checkbox = () => screen.findByRole('checkbox', { name: switchLabel })
const switchDefault = { value: null, effective: true, editable: true }

const dropdown = () =>
  screen.findByRole<HTMLSelectElement>('combobox', {
    name: 'Explanation language',
  })
// The frontend base URL carries a path and a trailing slash: the link must
// resolve against its origin alone.
const expectHelpLink = () => {
  const link = screen.getByRole('link', {
    name: 'How explanation languages work',
  })
  expect(link).toHaveAttribute(
    'href',
    'http://localhost:5173/help/explanation-language'
  )
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noreferrer')
}
const shown = (select: HTMLSelectElement) =>
  select.selectedOptions[0]?.textContent

// Waits for every setting on the page to finish loading.
const settled = () =>
  waitFor(() => expect(screen.queryAllByText('Loading...')).toHaveLength(0))

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(chrome.storage.local.get).mockResolvedValue({})
  jest.mocked(chrome.storage.local.set).mockResolvedValue(undefined)
})

describe('Explanation language on the Options page (ADR-129)', () => {
  it('shows the server value and saves a change', async () => {
    server(reply(prefs('zh-Hans')), reply(prefs('en')))
    render(<Options />)

    const select = await dropdown()
    expect(shown(select)).toBe('Simplified Chinese')
    expectHelpLink()
    expect([...select.options].map(o => o.textContent)).toEqual([
      'Simplified Chinese',
      'English',
    ])

    fireEvent.change(select, { target: { value: 'en' } })

    expect(shown(select)).toBe('English')
    expect(select).toBeDisabled()
    await waitFor(() => expect(writes()).toEqual([
      { type: 'updatePreferences', changes: { explanationLanguage: 'en' } },
    ]))
    await waitFor(() => expect(select).toBeEnabled())
    expect(shown(select)).toBe('English')
  })

  it('selects no language for a value it does not know, and writes nothing', async () => {
    server(reply(prefs('zh-Hant')))
    render(<Options />)

    const select = await dropdown()

    expect(select.value).toBe('')
    expect(shown(select)).toBe('')
    expect(writes()).toEqual([])
  })

  it('shows the cached value, disabled, when the server cannot be reached', async () => {
    server(unavailable)
    cache(prefs('en'))
    render(<Options />)

    const select = await dropdown()

    expect(shown(select)).toBe('English')
    expect(select).toBeDisabled()
    await settled()
    expectHelpLink()
  })

  it('says it could not load when there is nothing cached either', async () => {
    server(unavailable)
    render(<Options />)
    await settled()

    expect(
      screen.getByRole('heading', { name: 'Explanations' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('combobox')).toBeNull()
    expectHelpLink()
    expect(
      screen.getAllByText(/Couldn't load this setting/)
    ).toHaveLength(2)
  })

  it('asks a signed-out user to sign in', async () => {
    server({
      success: false,
      sessionExpired: true,
      error: 'Not signed in',
    })
    render(<Options />)
    await settled()

    expect(screen.queryByRole('combobox')).toBeNull()
    expectHelpLink()
    expect(
      screen.getAllByText(/Sign in from the Catglish toolbar popup/)
    ).toHaveLength(2)
  })

  it('is not shown when the server does not send the preference', async () => {
    server(reply(prefs()))
    render(<Options />)
    await settled()

    expect(screen.queryByRole('combobox')).toBeNull()
    expect(
      screen.queryByRole('heading', { name: 'Explanations' })
    ).toBeNull()
  })
})

it.each([
  ['default on', switchDefault, true],
  ['off', { ...switchDefault, value: false, effective: false }, false],
])('shows the effective switch state when %s', async (_name, view, checked) => {
  server(reply(prefs('en', view)))
  render(<Options />)

  const box = await checkbox()
  expect(box).toHaveProperty('checked', checked)
  expect(box).toBeEnabled()
})

it('keeps an uneditable switch read-only while the language stays editable', async () => {
  server(reply(prefs('en', { ...switchDefault, editable: false })))
  render(<Options />)

  const box = await checkbox()
  expect(box).toBeDisabled()
  fireEvent.click(box)
  expect(await dropdown()).toBeEnabled()
  expect(writes()).toEqual([])
})

it.each([
  ['signs out', { sessionExpired: true }],
  ['replies without the switch preference', reply(prefs('en'))],
  ['is unreachable', unavailable],
])('shows the cached switch read-only while loading and then handles a server that %s', async (_name, response) => {
  const read = deferred<unknown>()
  cache(prefs('en', switchDefault))
  server(read.promise)
  render(<Options />)

  const box = await checkbox()
  const select = await dropdown()
  expect(box).toBeChecked()
  expect(box).toBeDisabled()
  expect(select).toBeDisabled()
  fireEvent.click(box)

  await act(async () => read.resolve(response))
  if (response === unavailable) {
    expect(box).toBeInTheDocument()
    expect(box).toBeChecked()
    expect(box).toBeDisabled()
    fireEvent.click(box)
    expect(select).toBeDisabled()
  } else {
    expect(screen.queryByRole('checkbox', { name: switchLabel })).toBeNull()
    if ('sessionExpired' in response) {
      expect(screen.queryByRole('combobox', { name: 'Explanation language' })).toBeNull()
      expect(screen.getAllByText(/Sign in from the Catglish toolbar popup/)).toHaveLength(2)
    } else {
      expect(select).toBeEnabled()
    }
  }
  expect(writes()).toEqual([])
})

const saveDirections = [
  { name: 'checkbox', changes: { explanationLanguageSwitch: true } },
  { name: 'dropdown', changes: { explanationLanguage: 'en' } },
] as const
const switchOff = { ...switchDefault, value: false, effective: false }

it.each(saveDirections)('shares a pending $name save and adopts both returned values', async ({ name, changes }) => {
  const save = deferred<unknown>()
  server(reply(prefs('zh-Hans', switchOff)), save.promise)
  render(<Options />)
  const box = await checkbox()
  const select = await dropdown()
  const chooseEnglish = () => fireEvent.change(select, { target: { value: 'en' } })
  const toggleSwitch = () => fireEvent.click(box)
  const [first, second] = name === 'checkbox'
    ? [toggleSwitch, chooseEnglish]
    : [chooseEnglish, toggleSwitch]

  first()
  expect(box).toBeDisabled()
  expect(select).toBeDisabled()
  const expected = [{ type: 'updatePreferences', changes }]
  await waitFor(() => expect(writes()).toEqual(expected))
  second()
  expect(writes()).toEqual(expected)

  const returned = name === 'checkbox'
    ? prefs('en', switchOff)
    : prefs('zh-Hans', switchDefault)
  await act(async () => save.resolve(reply(returned)))
  expect(writes()).toEqual(expected)
  expect(select).toHaveValue(name === 'checkbox' ? 'en' : 'zh-Hans')
  expect(box).toHaveProperty('checked', name === 'dropdown')
  expect(select).toBeEnabled()
  expect(box).toBeEnabled()
})

it.each(saveDirections)('restores both confirmed values after a failed $name save', async ({ name, changes }) => {
  server(reply(prefs('zh-Hans', switchOff)), unavailable)
  render(<Options />)
  const box = await checkbox()
  const select = await dropdown()

  if (name === 'checkbox') fireEvent.click(box)
  else fireEvent.change(select, { target: { value: 'en' } })

  expect(await screen.findByRole('alert')).toHaveTextContent(
    "Couldn't save the explanation language."
  )
  expect(writes()).toEqual([{ type: 'updatePreferences', changes }])
  expect(box).not.toBeChecked()
  expect(select).toHaveValue('zh-Hans')
  expect(box).toBeEnabled()
  expect(select).toBeEnabled()
})
