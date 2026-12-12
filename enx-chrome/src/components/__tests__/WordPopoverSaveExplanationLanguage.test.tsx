import { act, fireEvent, render, screen } from '@testing-library/react'
import { Provider, createStore } from 'jotai'
import WordPopover from '@/components/WordPopover'
import { SAVE_FAILED_MESSAGE } from '@/lib/explanationLanguage'
import {
  fetchPreferences,
  readCachedPreferences,
  updatePreferences,
  type PreferencesData,
  type PreferencesResult,
} from '@/lib/serverPreferences'
import {
  currentWordAtom,
  errorAtom,
  isTranslatingAtom,
  sessionUnverifiedAtom,
  signedOutAtom,
} from '@/store/atoms'
import type { WordData } from '@/types'

jest.mock('@/lib/aiLookup', () => ({
  billingUrl: () => 'https://enx.example.test/billing',
  stopAutomaticAiLookup: jest.fn(),
}))
jest.mock('@/lib/serverPreferences', () => ({
  fetchPreferences: jest.fn(),
  readCachedPreferences: jest.fn(),
  updatePreferences: jest.fn(),
}))

const light = (language?: 'zh-Hans' | 'en'): WordData => ({
  Id: 'w-light',
  Key: 'light',
  English: 'light',
  Pronunciation: '',
  Chinese: '光',
  WordType: 0,
  ...(language ? { ExplanationLanguage: language } : {}),
})

const preferences = (effective: unknown): PreferencesData =>
  ({
    explanationLanguage: { effective, editable: true },
  }) as unknown as PreferencesData

const ok = (effective: unknown): PreferencesResult => ({
  ok: true,
  data: preferences(effective),
})

const pending = <T,>() => {
  let finish: (value: T) => void = () => {}
  const promise = new Promise<T>(resolve => {
    finish = resolve
  })
  return { promise, finish: (value: T) => act(async () => finish(value)) }
}

const open = async (
  options: {
    setUp?: (store: ReturnType<typeof createStore>) => void
    variant?: 'dictionary' | 'hint'
    anonymous?: boolean
    onChange?: jest.Mock
  } = {}
) => {
  const { setUp = () => {}, variant = 'dictionary' } = options
  const store = createStore()
  store.set(currentWordAtom, light('en'))
  setUp(store)
  await act(async () => {
    render(
      <Provider store={store}>
        <WordPopover
          word="light"
          variant={variant}
          onClose={jest.fn()}
          onMarkKnown={jest.fn()}
          onOpenSentencePanel={jest.fn()}
          onExplanationLanguageChanged={
            options.anonymous ? undefined : (options.onChange ?? jest.fn())
          }
        />
      </Provider>
    )
  })
  return store
}

const english = () =>
  screen.queryByRole('button', { name: 'Always explain in English' })
const chinese = () =>
  screen.queryByRole('button', { name: 'Always explain in Chinese' })

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(readCachedPreferences).mockResolvedValue(null)
  jest.mocked(fetchPreferences).mockResolvedValue(ok('zh-Hans'))
})

describe('"Always explain in …" on the word popover (ADR-129)', () => {
  it('is offered for English over a zh-Hans preference, and not before or after the switch back', async () => {
    const store = await open({
      setUp: s => s.set(currentWordAtom, light('zh-Hans')),
    })
    expect(english()).toBeNull()

    await act(async () => store.set(currentWordAtom, light('en')))
    expect(english()).toBeEnabled()

    await act(async () => store.set(currentWordAtom, light('zh-Hans')))
    expect(english()).toBeNull()
    expect(chinese()).toBeNull()
  })

  it('offers Chinese over an en preference', async () => {
    jest.mocked(fetchPreferences).mockResolvedValue(ok('en'))

    await open({ setUp: s => s.set(currentWordAtom, light('zh-Hans')) })

    expect(chinese()).toBeEnabled()
    expect(english()).toBeNull()
  })

  it('waits for a successful read, not the cached copy', async () => {
    jest.mocked(readCachedPreferences).mockResolvedValue(preferences('zh-Hans'))
    const read = pending<PreferencesResult>()
    jest.mocked(fetchPreferences).mockReturnValue(read.promise)

    await open()
    expect(english()).toBeNull()

    await read.finish(ok('zh-Hans'))
    expect(english()).toBeEnabled()
  })

  it.each([
    ['the read failed', { ok: false, reason: 'unavailable' }],
    ['effective is missing', { ok: true, data: {} }],
    ['effective is unrecognized', ok('fr')],
  ])('is hidden when %s', async (_name, result) => {
    jest.mocked(fetchPreferences).mockResolvedValue(result as PreferencesResult)

    await open()

    expect(english()).toBeNull()
  })

  it('is hidden for anonymous access', async () => {
    await open({ anonymous: true })

    expect(english()).toBeNull()
  })

  it.each<[string, (store: ReturnType<typeof createStore>) => void]>([
    ['translating', s => s.set(isTranslatingAtom, true)],
    ['an error', s => s.set(errorAtom, 'Something went wrong')],
    ['no definition', s => s.set(currentWordAtom, null)],
    ['the signed-out notice', s => s.set(signedOutAtom, true)],
    ['the unverified notice', s => s.set(sessionUnverifiedAtom, 'lookup')],
  ])('is hidden while %s', async (_name, setUp) => {
    await open({ setUp })

    expect(english()).toBeNull()
  })

  it('is hidden on the hint variant', async () => {
    await open({ variant: 'hint' })

    expect(english()).toBeNull()
  })

  it('saves once, is disabled in flight, then disappears without a re-read', async () => {
    const save = pending<PreferencesResult>()
    jest.mocked(updatePreferences).mockReturnValue(save.promise)
    const onChange = jest.fn()
    await open({ onChange })

    fireEvent.click(english()!)

    expect(updatePreferences).toHaveBeenCalledTimes(1)
    expect(updatePreferences).toHaveBeenCalledWith({ explanationLanguage: 'en' })
    expect(english()).toBeDisabled()

    await save.finish(ok('en'))

    expect(english()).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('stays, enabled again, with the failure message when the save fails', async () => {
    jest
      .mocked(updatePreferences)
      .mockResolvedValue({ ok: false, reason: 'unavailable' })
    await open()

    await act(async () => fireEvent.click(english()!))

    expect(english()).toBeEnabled()
    expect(screen.getByText(SAVE_FAILED_MESSAGE)).toBeInTheDocument()
  })

  it('leaves the 中 / EN switch saving nothing', async () => {
    const onChange = jest.fn()
    await open({ onChange })

    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Simplified Chinese' }))
    )

    expect(onChange).toHaveBeenCalledWith('zh-Hans')
    expect(updatePreferences).not.toHaveBeenCalled()
  })
})
