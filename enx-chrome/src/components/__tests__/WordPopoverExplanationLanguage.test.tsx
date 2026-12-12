import { act, fireEvent, render, screen } from '@testing-library/react'
import { Provider, createStore } from 'jotai'
import WordPopover from '@/components/WordPopover'
import {
  fetchPreferences,
  readCachedPreferences,
  updatePreferences,
} from '@/lib/serverPreferences'
import {
  currentWordAtom,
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

// A re-read the test answers by hand.
const pending = () => {
  let finish: () => void = () => {}
  const promise = new Promise<void>(resolve => {
    finish = resolve
  })
  return { promise, finish: () => act(async () => finish()) }
}

const open = async (
  options: {
    setUp?: (store: ReturnType<typeof createStore>) => void
    variant?: 'dictionary' | 'hint'
    onChange?: ((language: 'zh-Hans' | 'en') => Promise<void> | void) | null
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
