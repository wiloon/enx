import { act, fireEvent, render, screen } from '@testing-library/react'
import UiLanguageBar from '../UiLanguageBar'

let pathname = '/'
jest.mock('next/navigation', () => ({
  usePathname: () => pathname,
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
