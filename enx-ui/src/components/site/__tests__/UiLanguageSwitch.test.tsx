import { fireEvent, screen } from '@testing-library/react'
import UiLanguageSwitch from '../UiLanguageSwitch'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import { renderWithIntl } from '@/test-utils/intl'

const push = jest.fn()
const refresh = jest.fn()
let pathname = '/privacy'

jest.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push, refresh }),
}))

const clearChoice = () => {
  document.cookie = 'catglish_ui_language=; Max-Age=0; Path=/'
}

beforeEach(() => {
  push.mockClear()
  clearChoice()
  pathname = '/privacy'
})

afterAll(clearChoice)

// ADR-096 Decision 4: the switch is the only thing that writes the choice
// cookie, and it moves a localised page to its other-language URL.
describe.each(['bar', 'menu'] as const)('UiLanguageSwitch (%s)', (variant) => {
  it('takes an English legal page to its Chinese URL and records the choice', () => {
    renderWithIntl(<UiLanguageSwitch variant={variant} />)

    fireEvent.click(screen.getByRole('button', { name: /简体中文/ }))

    expect(document.cookie).toContain('catglish_ui_language=zh')
    expect(push).toHaveBeenCalledWith('/zh/privacy')
  })

  it('takes a Chinese legal page back to the unprefixed URL', () => {
    pathname = '/zh/terms'
    renderWithIntl(<UiLanguageSwitch variant={variant} />, 'zh')

    fireEvent.click(screen.getByRole('button', { name: /English/ }))

    expect(document.cookie).toContain('catglish_ui_language=en')
    expect(push).toHaveBeenCalledWith('/terms')
  })

  it('records the choice but stays on a page that is not localised', () => {
    pathname = '/help'
    renderWithIntl(<UiLanguageSwitch variant={variant} />)

    fireEvent.click(screen.getByRole('button', { name: /简体中文/ }))

    expect(document.cookie).toContain('catglish_ui_language=zh')
    expect(push).not.toHaveBeenCalled()
  })
})

describe('UiLanguageSwitch on a Chinese-default deployment', () => {
  beforeEach(() => setRuntimeEnv({ UI_DEFAULT_LANGUAGE: 'zh' }))
  afterEach(() => setRuntimeEnv({}))

  it('takes the unprefixed Chinese pricing page to /en/pricing', () => {
    pathname = '/pricing'
    renderWithIntl(<UiLanguageSwitch variant="bar" />, 'zh')

    fireEvent.click(screen.getByRole('button', { name: /English/ }))

    expect(document.cookie).toContain('catglish_ui_language=en')
    expect(push).toHaveBeenCalledWith('/en/pricing')
  })

  it('takes /en/pricing back to the unprefixed URL', () => {
    pathname = '/en/pricing'
    renderWithIntl(<UiLanguageSwitch variant="menu" />)

    fireEvent.click(screen.getByRole('button', { name: /简体中文/ }))

    expect(document.cookie).toContain('catglish_ui_language=zh')
    expect(push).toHaveBeenCalledWith('/pricing')
  })

  it.each([
    ['/beta', 'zh', /English/, '/en/beta'],
    ['/en/beta', 'en', /简体中文/, '/beta'],
  ] as const)(
    'takes %s to the other-language beta page',
    (from, language, button, to) => {
      pathname = from
      renderWithIntl(<UiLanguageSwitch variant="bar" />, language)

      fireEvent.click(screen.getByRole('button', { name: button }))

      expect(push).toHaveBeenCalledWith(to)
    }
  )
})

describe('UiLanguageSwitch on the English-default beta page', () => {
  it.each([
    ['/beta', 'en', /简体中文/, '/zh/beta'],
    ['/zh/beta', 'zh', /English/, '/beta'],
  ] as const)(
    'takes %s to the other-language beta page',
    (from, language, button, to) => {
      pathname = from
      renderWithIntl(<UiLanguageSwitch variant="bar" />, language)

      fireEvent.click(screen.getByRole('button', { name: button }))

      expect(push).toHaveBeenCalledWith(to)
    }
  )
})

describe('UiLanguageSwitch on /welcome (localised by choice)', () => {
  beforeEach(() => {
    pathname = '/welcome'
    refresh.mockClear()
  })

  it('records the choice and refreshes the route in place', () => {
    renderWithIntl(<UiLanguageSwitch variant="bar" />, 'zh')

    fireEvent.click(screen.getByRole('button', { name: /English/ }))

    expect(document.cookie).toContain('catglish_ui_language=en')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(push).not.toHaveBeenCalled()
  })

  it('does not refresh a page with no Chinese version', () => {
    pathname = '/help'
    renderWithIntl(<UiLanguageSwitch variant="bar" />)

    fireEvent.click(screen.getByRole('button', { name: /简体中文/ }))

    expect(refresh).not.toHaveBeenCalled()
  })
})

// The auth routes sit outside [locale] and follow the choice like /welcome:
// the server locale cannot be read from the pathname.
describe.each(['/sign-in', '/sign-up', '/sign-in/factor-one'])(
  'UiLanguageSwitch on %s (localised by choice)',
  (path) => {
    beforeEach(() => {
      pathname = path
      refresh.mockClear()
    })

    it('writes the choice and re-renders the current URL in place', () => {
      renderWithIntl(<UiLanguageSwitch variant="bar" />)

      fireEvent.click(screen.getByRole('button', { name: /简体中文/ }))

      expect(document.cookie).toContain('catglish_ui_language=zh')
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(push).not.toHaveBeenCalled()
    })

    it('does not write the choice when only rendered', () => {
      renderWithIntl(<UiLanguageSwitch variant="menu" />, 'zh')
      expect(document.cookie).not.toContain('catglish_ui_language')
    })
  }
)

describe('UiLanguageSwitch in the menu', () => {
  it('lists both languages and marks the current one', () => {
    renderWithIntl(<UiLanguageSwitch variant="menu" />, 'zh')

    expect(screen.getByRole('group', { name: '界面语言' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '简体中文' })).toHaveAttribute(
      'aria-current',
      'true'
    )
    expect(screen.getByRole('button', { name: 'English' })).not.toHaveAttribute(
      'aria-current'
    )
  })
})
