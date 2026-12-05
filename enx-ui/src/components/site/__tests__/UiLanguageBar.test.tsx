import { act, fireEvent, render, screen } from '@testing-library/react'
import { LANGUAGE_BAR_SHOWN_KEY } from '@/lib/uiLanguageBar'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import UiLanguageBar from '../UiLanguageBar'
import { setRuntimeEnv } from '@/test/runtimeEnv'

let pathname = '/'
const refresh = jest.fn()
jest.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ refresh }),
}))
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: React.ComponentProps<'a'>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const PROMPTS = { en: 'View this page in English', zh: '查看中文版' }

function setLanguages(languages: string[]) {
  Object.defineProperty(window.navigator, 'languages', {
    value: languages,
    configurable: true,
  })
}

const choice = () => /catglish_ui_language=(\w+)/.exec(document.cookie)?.[1]

function renderBar(closeLabel = 'Close') {
  return render(<UiLanguageBar prompts={PROMPTS} closeLabel={closeLabel} />)
}

beforeEach(() => {
  pathname = '/'
  window.localStorage.clear()
  document.cookie = 'catglish_ui_language=; Max-Age=0; Path=/'
  setLanguages(['zh-CN'])
})

describe('UiLanguageBar with English only offered', () => {
  afterEach(() => setRuntimeEnv({}))

  it('shows no offer and leaves the once-only marker unclaimed', () => {
    setRuntimeEnv({ ENX_UI_LANGUAGES: 'en' })
    renderBar()
    expect(screen.queryByRole('link')).toBeNull()
    expect(window.localStorage.getItem(LANGUAGE_BAR_SHOWN_KEY)).toBeNull()
  })

  it('offers the bar after rollout to a browser that never saw it', () => {
    setRuntimeEnv({ ENX_UI_LANGUAGES: 'en' })
    renderBar().unmount()
    setRuntimeEnv({ ENX_UI_LANGUAGES: 'en,zh' })
    renderBar()
    expect(screen.getByRole('link', { name: '查看中文版' })).toBeInTheDocument()
  })
})

describe('UiLanguageBar', () => {
  it('offers Chinese on an English page and links to the same page in Chinese', () => {
    pathname = '/pricing'
    renderBar()
    const link = screen.getByRole('link', { name: '查看中文版' })
    expect(link).toHaveAttribute('href', '/zh/pricing')
    expect(link).toHaveAttribute('lang', 'zh-Hans')
  })

  it('offers English on a Chinese page and links back to the unprefixed URL', () => {
    pathname = '/zh'
    setLanguages(['en-US'])
    renderBar('关闭')
    const link = screen.getByRole('link', { name: 'View this page in English' })
    expect(link).toHaveAttribute('href', '/')
    expect(link).toHaveAttribute('lang', 'en')
    expect(screen.getByRole('button', { name: '关闭' })).toBeInTheDocument()
  })

  it('shows nothing for a matching preference', () => {
    setLanguages(['en-US'])
    renderBar()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('records the page language as the choice on a visit, and again after client navigation', () => {
    setLanguages(['fr'])
    const { rerender } = renderBar()
    expect(choice()).toBe('en')
    pathname = '/zh/terms'
    rerender(<UiLanguageBar prompts={PROMPTS} closeLabel="Close" />)
    expect(choice()).toBe('zh')
  })

  it('closing hides the bar at once and leaves the recorded choice', () => {
    renderBar()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('link')).toBeNull()
    expect(choice()).toBe('en')
  })

  it('shows only once: a later mount finds the marker', () => {
    const first = renderBar()
    expect(screen.getByRole('link')).toBeInTheDocument()
    first.unmount()
    renderBar()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('on a back/forward cache restore, re-records the page and drops the seen prompt', () => {
    renderBar()
    expect(screen.getByRole('link')).toBeInTheDocument()
    document.cookie = 'catglish_ui_language=zh; Path=/'
    act(() => {
      const event = new Event('pageshow') as PageTransitionEvent
      Object.defineProperty(event, 'persisted', { value: true })
      window.dispatchEvent(event)
    })
    expect(screen.queryByRole('link')).toBeNull()
    expect(choice()).toBe('en')
  })

  it('keeps the bar on its page and hides it after navigating within the layout', () => {
    const { rerender } = renderBar()
    expect(screen.getByRole('link')).toBeInTheDocument()
    pathname = '/pricing'
    act(() => {
      rerender(<UiLanguageBar prompts={PROMPTS} closeLabel="Close" />)
    })
    expect(screen.queryByRole('link')).toBeNull()
  })
})

describe('UiLanguageBar on a Chinese-default deployment', () => {
  beforeEach(() => setRuntimeEnv({ UI_DEFAULT_LANGUAGE: 'zh' }))
  afterEach(() => setRuntimeEnv({}))

  it('records zh on the unprefixed page and en on its /en version', () => {
    setLanguages(['fr'])
    pathname = '/pricing'
    const { rerender } = renderBar()
    expect(choice()).toBe('zh')
    pathname = '/en/pricing'
    rerender(<UiLanguageBar prompts={PROMPTS} closeLabel="Close" />)
    expect(choice()).toBe('en')
  })

  it('offers English on an unprefixed page, linking to /en', () => {
    setLanguages(['en-US'])
    pathname = '/pricing'
    renderBar()
    expect(
      screen.getByRole('link', { name: 'View this page in English' })
    ).toHaveAttribute('href', '/en/pricing')
  })

  it('offers Chinese on an /en page, linking to the unprefixed URL', () => {
    setLanguages(['zh-CN'])
    pathname = '/en/pricing'
    renderBar()
    expect(screen.getByRole('link', { name: '查看中文版' })).toHaveAttribute(
      'href',
      '/pricing'
    )
  })
})

// /welcome: its language follows the choice cookie, not the URL, so the bar
// is told the rendered language and only reads the cookie, never writes it.
describe('UiLanguageBar on a page localised by choice (/welcome)', () => {
  function renderWelcomeBar(rendered: 'en' | 'zh') {
    return render(
      <UiLanguageBar
        prompts={PROMPTS}
        closeLabel="Close"
        renderedLocale={rendered}
      />
    )
  }

  beforeEach(() => {
    pathname = '/welcome'
    refresh.mockClear()
  })

  it.each([
    ['en', ['zh-CN'], '查看中文版'],
    ['zh', ['en-US'], 'View this page in English'],
  ] as const)(
    'offers the other language of a %s page to a browser preferring it',
    (rendered, languages, offer) => {
      setLanguages([...languages])
      renderWelcomeBar(rendered)
      expect(screen.getByRole('button', { name: offer })).toBeInTheDocument()
    }
  )

  it('shows nothing when the browser matches the rendered language', () => {
    setLanguages(['en-US'])
    renderWelcomeBar('en')
    expect(screen.queryByTestId('ui-language-bar')).toBeNull()
  })

  it('leaves the choice cookie untouched on mount and on a cache restore', () => {
    document.cookie = 'catglish_ui_language=zh; Path=/'
    setLanguages(['en-US'])
    renderWelcomeBar('zh')
    // Another tab changes the choice while this page sits in the cache.
    document.cookie = 'catglish_ui_language=en; Path=/'
    act(() => {
      const event = new Event('pageshow') as PageTransitionEvent
      Object.defineProperty(event, 'persisted', { value: true })
      window.dispatchEvent(event)
    })
    expect(choice()).toBe('en')
  })

  it('drops the offer once the rendered language reaches the offered one', () => {
    setLanguages(['zh-CN'])
    const view = renderWelcomeBar('en')
    expect(screen.getByTestId('ui-language-bar')).toBeInTheDocument()
    // The header switch re-renders the same pathname in Chinese.
    view.rerender(
      <UiLanguageBar prompts={PROMPTS} closeLabel="Close" renderedLocale="zh" />
    )
    expect(screen.queryByTestId('ui-language-bar')).toBeNull()
  })

  it('keeps the offer gone when the header switch goes there and back', () => {
    setLanguages(['zh-CN'])
    const view = renderWelcomeBar('en')
    expect(screen.getByTestId('ui-language-bar')).toBeInTheDocument()
    const bar = (locale: 'en' | 'zh') => (
      <UiLanguageBar
        prompts={PROMPTS}
        closeLabel="Close"
        renderedLocale={locale}
      />
    )
    view.rerender(bar('zh'))
    view.rerender(bar('en'))
    expect(screen.queryByTestId('ui-language-bar')).toBeNull()
  })

  it('sets no cookie when a visitor without a choice opens the page', () => {
    renderWelcomeBar('en')
    expect(choice()).toBeUndefined()
  })

  it('writes the choice and refreshes the route in place when activated', () => {
    renderWelcomeBar('en')
    fireEvent.click(screen.getByRole('button', { name: '查看中文版' }))
    expect(choice()).toBe('zh')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('ui-language-bar')).toBeNull()
  })

  it('shares the once-per-browser marker with the localised pages', () => {
    window.localStorage.setItem('catglish_language_bar_shown', '1')
    renderWelcomeBar('en')
    expect(screen.queryByTestId('ui-language-bar')).toBeNull()
  })
})

// The auth routes are unprefixed and follow the choice too: the bar offers
// both directions from the rendered language, never from the pathname.
describe('UiLanguageBar on an auth route', () => {
  beforeEach(() => {
    pathname = '/sign-in/factor-one'
    refresh.mockClear()
  })

  it.each([
    ['en', ['zh-CN'], '查看中文版', 'zh'],
    ['zh', ['en-US'], 'View this page in English', 'en'],
  ] as const)(
    'on a %s form offers the other language, writes it and refreshes in place',
    (rendered, languages, offer, written) => {
      setLanguages([...languages])
      render(
        <UiLanguageBar
          prompts={PROMPTS}
          closeLabel="Close"
          renderedLocale={rendered}
        />
      )
      expect(choice()).toBeUndefined()
      fireEvent.click(screen.getByRole('button', { name: offer }))
      expect(choice()).toBe(written)
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(screen.queryByTestId('ui-language-bar')).toBeNull()
    }
  )

  it('keeps a choice changed while the auth page was cached on a restore', () => {
    setLanguages(['en-US'])
    document.cookie = 'catglish_ui_language=zh; Path=/'
    render(
      <UiLanguageBar prompts={PROMPTS} closeLabel="Close" renderedLocale="zh" />
    )
    // Another tab switches to English while this page sits in the cache.
    document.cookie = 'catglish_ui_language=en; Path=/'
    act(() => {
      const event = new Event('pageshow') as PageTransitionEvent
      Object.defineProperty(event, 'persisted', { value: true })
      window.dispatchEvent(event)
    })
    expect(choice()).toBe('en')
  })

  it('does not reappear after its first appearance on a public page', () => {
    window.localStorage.setItem('catglish_language_bar_shown', '1')
    setLanguages(['zh-CN'])
    render(
      <UiLanguageBar prompts={PROMPTS} closeLabel="Close" renderedLocale="en" />
    )
    expect(screen.queryByTestId('ui-language-bar')).toBeNull()
  })
})
