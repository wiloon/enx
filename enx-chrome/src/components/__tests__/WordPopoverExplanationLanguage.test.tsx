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
  lookupNoticeAtom,
  sessionUnverifiedAtom,
  signedOutAtom,
} from '@/store/atoms'
import type { WordData } from '@/types'

jest.mock('@/lib/aiLookup', () => ({
  billingUrl: () => 'https://enx.example.test/billing',
  stopAutomaticAiLookup: jest.fn(),
}))
jest.mock('@/lib/serverPreferences', () => ({
  watchCachedPreferences: () => () => {},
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

// A re-read (or a save) the test answers by hand.
const pending = <T = void,>() => {
  let finish: (value: T) => void = () => {}
  const promise = new Promise<T>(resolve => {
    finish = resolve
  })
  return { promise, finish: (value?: T) => act(async () => finish(value as T)) }
}

const open = async (
  options: {
    setUp?: (store: ReturnType<typeof createStore>) => void
    variant?: 'dictionary' | 'hint'
    onChange?: ((language: 'zh-Hans' | 'en') => Promise<void> | void) | null
    readLanguagePreferences?: () => Promise<PreferencesResult>
  } = {}
) => {
  const { setUp = () => {}, variant = 'dictionary' } = options
  // null: no handler at all, as in anonymous mode.
  const onChange =
    options.onChange === null ? undefined : (options.onChange ?? jest.fn())
  const store = createStore()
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
          onExplanationLanguageChanged={onChange}
          readLanguagePreferences={options.readLanguagePreferences}
        />
      </Provider>
    )
  })
  return store
}

const chinese = () =>
  screen.getByRole('button', { name: 'Simplified Chinese' })
const english = () => screen.getByRole('button', { name: 'English' })
const noSwitch = () =>
  expect(
    screen.queryByRole('group', { name: 'Explanation language' })
  ).toBeNull()
const selected = () =>
  [chinese(), english()]
    .filter(b => b.getAttribute('aria-pressed') === 'true')
    .map(b => b.textContent)

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(readCachedPreferences).mockResolvedValue(null)
  jest.mocked(fetchPreferences).mockResolvedValue({
    ok: false,
    reason: 'unavailable',
  })
})

describe('the explanation language switch on the word popover (ADR-129)', () => {
  it.each([
    ['English', light('en'), ['EN']],
    ['Chinese', light('zh-Hans'), ['中']],
    ['a definition without a language (zh-Hans)', light(), ['中']],
    ['nothing before a definition shows', null, []],
  ])('presses the language on screen: %s', async (_name, word, pressed) => {
    await open({ setUp: store => store.set(currentWordAtom, word) })

    expect(selected()).toEqual(pressed)
    expect(chinese()).toBeEnabled()
    expect(english()).toBeEnabled()
  })

  it('re-reads in the chosen language, saves nothing, and is disabled until the re-read ends', async () => {
    const reread = pending()
    const onChange = jest.fn(() => reread.promise)
    await open({
      setUp: store => store.set(currentWordAtom, light('zh-Hans')),
      onChange,
    })

    fireEvent.click(english())

    expect(onChange).toHaveBeenCalledWith('en')
    expect(updatePreferences).not.toHaveBeenCalled()
    expect(chinese()).toBeDisabled()
    expect(english()).toBeDisabled()

    await reread.finish()

    expect(chinese()).toBeEnabled()
    expect(english()).toBeEnabled()
    expect(updatePreferences).not.toHaveBeenCalled()
  })

  it('follows the definition that arrives, not the click', async () => {
    const store = await open({
      setUp: s => s.set(currentWordAtom, light('zh-Hans')),
    })

    await act(async () => store.set(currentWordAtom, light('en')))

    expect(selected()).toEqual(['EN'])
  })

  it('does nothing when the pressed side is clicked', async () => {
    const onChange = jest.fn()
    await open({
      setUp: store => store.set(currentWordAtom, light('zh-Hans')),
      onChange,
    })

    fireEvent.click(chinese())

    expect(onChange).not.toHaveBeenCalled()
  })

  it('is hidden without a handler (anonymous mode)', async () => {
    await open({ onChange: null })

    noSwitch()
  })

  it.each<[string, (store: ReturnType<typeof createStore>) => void]>([
    ['the signed-out notice', store => store.set(signedOutAtom, true)],
    [
      'the unverified notice',
      store => store.set(sessionUnverifiedAtom, 'lookup'),
    ],
    [
      'a signed-out lookup notice',
      store =>
        store.set(lookupNoticeAtom, {
          success: false,
          error: 'Session expired',
          sessionExpired: true,
        }),
    ],
  ])('is hidden next to %s', async (_name, setUp) => {
    await open({ setUp })

    noSwitch()
  })

  it('is not part of the hint variant', async () => {
    await open({ variant: 'hint' })

    noSwitch()
  })
})

const preferences = (effective: unknown): PreferencesData =>
  ({
    explanationLanguage: { effective, editable: true },
  }) as unknown as PreferencesData

const ok = (effective: unknown): PreferencesResult => ({
  ok: true,
  data: preferences(effective),
})

const keepEnglish = () =>
  screen.queryByRole('button', { name: 'Always explain in English' })
const keepChinese = () =>
  screen.queryByRole('button', { name: 'Always explain in Chinese' })

// English on screen, as after a switch away from a zh-Hans preference.
const openShowingEnglish = (
  options: Parameters<typeof open>[0] = {}
) =>
  open({
    ...options,
    setUp: store => {
      store.set(currentWordAtom, light('en'))
      options.setUp?.(store)
    },
  })

describe('"Always explain in …" on the word popover (ADR-129)', () => {
  beforeEach(() => {
    jest.mocked(fetchPreferences).mockResolvedValue(ok('zh-Hans'))
  })

  it.each([false, true, null, undefined])(
    'uses the effective switch preference for an explicit value of %s',
    async value => {
      const result = ok('zh-Hans')
      if (result.ok && value !== undefined) {
        Object.assign(result.data, {
          explanationLanguageSwitch: { value, effective: value !== false, editable: true },
        })
      }
      jest.mocked(fetchPreferences).mockResolvedValue(result)

      await openShowingEnglish()

      if (value === false) {
        noSwitch()
        expect(keepEnglish()).toBeNull()
      } else {
        expect(english()).toBeEnabled()
        expect(keepEnglish()).toBeEnabled()
      }
    }
  )

  it('is offered for English over a zh-Hans preference, and not before or after the switch back', async () => {
    const store = await open({
      setUp: s => s.set(currentWordAtom, light('zh-Hans')),
    })
    expect(keepEnglish()).toBeNull()

    await act(async () => store.set(currentWordAtom, light('en')))
    expect(keepEnglish()).toBeEnabled()

    await act(async () => store.set(currentWordAtom, light('zh-Hans')))
    expect(keepEnglish()).toBeNull()
    expect(keepChinese()).toBeNull()
  })

  it('offers Chinese over an en preference', async () => {
    jest.mocked(fetchPreferences).mockResolvedValue(ok('en'))

    await open({ setUp: s => s.set(currentWordAtom, light('zh-Hans')) })

    expect(keepChinese()).toBeEnabled()
    expect(keepEnglish()).toBeNull()
  })

  it('waits for a successful read, not the cached copy', async () => {
    jest.mocked(readCachedPreferences).mockResolvedValue(preferences('zh-Hans'))
    const read = pending<PreferencesResult>()
    jest.mocked(fetchPreferences).mockReturnValue(read.promise)

    await openShowingEnglish()
    expect(keepEnglish()).toBeNull()

    await read.finish(ok('zh-Hans'))
    expect(keepEnglish()).toBeEnabled()
  })

  it.each([
    ['the read failed', { ok: false, reason: 'unavailable' }],
    ['effective is missing', { ok: true, data: {} }],
    ['effective is unrecognized', ok('fr')],
  ])('is hidden when %s', async (_name, result) => {
    jest.mocked(fetchPreferences).mockResolvedValue(result as PreferencesResult)

    await openShowingEnglish()

    expect(keepEnglish()).toBeNull()
  })

  it('is hidden for anonymous access', async () => {
    await openShowingEnglish({ onChange: null })

    expect(keepEnglish()).toBeNull()
  })

  it('offers to save based on the injected page preference reader', async () => {
    jest.mocked(fetchPreferences).mockResolvedValue(ok('en'))
    await openShowingEnglish({ readLanguagePreferences: async () => ok('zh-Hans') })

    expect(keepEnglish()).toBeEnabled()
    expect(fetchPreferences).not.toHaveBeenCalled()
  })

  it('does not start preference reads when the language editor is disabled', async () => {
    const readLanguagePreferences = jest.fn(async () => ok('zh-Hans'))
    await openShowingEnglish({ onChange: null, readLanguagePreferences })

    expect(readLanguagePreferences).not.toHaveBeenCalled()
    expect(readCachedPreferences).not.toHaveBeenCalled()
    expect(keepEnglish()).toBeNull()
  })

  it.each<[string, (store: ReturnType<typeof createStore>) => void]>([
    ['translating', s => s.set(isTranslatingAtom, true)],
    ['an error', s => s.set(errorAtom, 'Something went wrong')],
    ['no definition', s => s.set(currentWordAtom, null)],
    ['the signed-out notice', s => s.set(signedOutAtom, true)],
    ['the unverified notice', s => s.set(sessionUnverifiedAtom, 'lookup')],
  ])('is hidden while %s', async (_name, setUp) => {
    await openShowingEnglish({ setUp })

    expect(keepEnglish()).toBeNull()
  })

  it('is hidden on the hint variant', async () => {
    await openShowingEnglish({ variant: 'hint' })

    expect(keepEnglish()).toBeNull()
  })

  it('saves once, is disabled in flight, then disappears without a re-read', async () => {
    const save = pending<PreferencesResult>()
    jest.mocked(updatePreferences).mockReturnValue(save.promise)
    const onChange = jest.fn()
    await openShowingEnglish({ onChange })

    fireEvent.click(keepEnglish()!)

    expect(updatePreferences).toHaveBeenCalledTimes(1)
    expect(updatePreferences).toHaveBeenCalledWith({ explanationLanguage: 'en' })
    expect(keepEnglish()).toBeDisabled()

    await save.finish(ok('en'))

    expect(keepEnglish()).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('stays, enabled again, with the failure message when the save fails', async () => {
    jest
      .mocked(updatePreferences)
      .mockResolvedValue({ ok: false, reason: 'unavailable' })
    await openShowingEnglish()

    await act(async () => fireEvent.click(keepEnglish()!))

    expect(keepEnglish()).toBeEnabled()
    expect(screen.getByText(SAVE_FAILED_MESSAGE)).toBeInTheDocument()
  })
})
