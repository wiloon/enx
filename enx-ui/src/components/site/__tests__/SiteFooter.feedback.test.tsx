import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { CN_EDITION_PROFILE } from '@/lib/cnEdition'
import { LEGAL } from '@/lib/legal'
import { renderWithIntl } from '@/test-utils/intl'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import FeedbackEntry from '../FeedbackEntry'
import SiteFooter from '../SiteFooter'

let mockPathname = '/zh/privacy'
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
}))

let mockAuth = { isLoaded: true, isSignedIn: false }
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({
    ...mockAuth,
    user: null,
    signIn: jest.fn(),
    logout: jest.fn(),
  }),
}))

const fetchMock = jest.fn()

beforeEach(() => {
  // A refused send is logged by the API service.
  jest.spyOn(console, 'error').mockImplementation(() => {})
  mockPathname = '/zh/privacy'
  mockAuth = { isLoaded: true, isSignedIn: false }
  fetchMock.mockReset().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: '',
    json: async () => ({ success: true, recorded: true }),
  })
  global.fetch = fetchMock as unknown as typeof fetch
  window.history.pushState({}, '', '/zh/privacy?token=secret#top')
})

afterEach(() => setRuntimeEnv({}))

const trigger = (name: string) =>
  within(screen.getByRole('contentinfo')).getByRole('button', { name })

function openSignedInDialog(title: string, language?: 'en' | 'zh') {
  mockAuth = { isLoaded: true, isSignedIn: true }
  renderWithIntl(<SiteFooter />, language)
  fireEvent.click(trigger(title))
  return screen.getByRole('dialog', { name: title })
}

function fillFeedback(dialog: HTMLElement, label: string, text: string) {
  const box = within(dialog).getByRole('textbox', { name: label })
  fireEvent.change(box, { target: { value: text } })
  return box
}

describe.each([
  ['en', 'Send feedback'],
  ['zh', '发送反馈'],
] as const)('the footer feedback entry (%s page)', (language, label) => {
  it('shows the trigger label', () => {
    renderWithIntl(<SiteFooter />, language)
    expect(trigger(label)).toBeInTheDocument()
  })
})

describe('signed in', () => {
  it('opens the feedback dialog with the cleaned page URL and thanks the user after sending', async () => {
    const dialog = openSignedInDialog('Send feedback')
    fillFeedback(dialog, 'Your feedback', 'Great site')
    fireEvent.click(within(dialog).getByRole('button', { name: /^send/i }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/feedback')
    expect(JSON.parse(init.body).url).toBe('http://localhost/zh/privacy')
    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

const URL_MESSAGE =
  'invalid feedback: the page URL must be a web address starting with http:// or https://'

const COPY = {
  en: {
    title: 'Send feedback',
    intro: 'Tell us what went wrong or what could be better.',
    close: 'Close',
    label: 'Your feedback',
    counter: '1,990 characters left',
    send: 'Send',
    sending: 'Sending…',
    pageUrl: 'Page URL',
    noPage: 'No page',
    urlHelp:
      'Only the site and path are sent. Clear it to send without a page.',
    sent: 'Thanks — feedback sent',
    signIn: 'Sign in to send feedback',
    emailUs: 'Or contact us by email',
    invalidUrl:
      'The page URL must start with http:// or https://. Or clear the field to send without a page.',
  },
  zh: {
    title: '发送反馈',
    intro: '告诉我们哪里出了问题，或哪里可以做得更好。',
    close: '关闭',
    label: '你的反馈',
    counter: '还可输入 1,990 个字符',
    send: '发送',
    sending: '发送中…',
    pageUrl: '页面网址',
    noPage: '不附页面',
    urlHelp: '只会发送网站和路径。清空后将不附页面发送。',
    sent: '谢谢——反馈已发送',
    signIn: '登录后发送反馈',
    emailUs: '或通过电子邮件联系我们',
    invalidUrl:
      '页面网址必须以 http:// 或 https:// 开头；也可以清空该栏，不附页面发送。',
  },
} as const

describe.each(['en', 'zh'] as const)(
  'the feedback flow on a %s page',
  (language) => {
    const c = COPY[language]

    it('shows the signed-out dialog in the page language', () => {
      renderWithIntl(<SiteFooter />, language)
      fireEvent.click(trigger(c.title))
      const dialog = screen.getByRole('dialog', { name: c.title })
      expect(within(dialog).getByRole('heading')).toHaveTextContent(c.title)
      const close = within(dialog).getByRole('button', { name: c.close })
      expect(close).toHaveAttribute('title', c.close)
      expect(
        within(dialog).getByRole('link', { name: c.signIn })
      ).toBeInTheDocument()
      expect(within(dialog).getByText(c.emailUs)).toBeInTheDocument()
    })

    it('shows the feedback dialog and the toast in the page language', async () => {
      const dialog = openSignedInDialog(c.title, language)
      expect(within(dialog).getByText(c.intro)).toBeInTheDocument()
      const close = within(dialog).getByRole('button', { name: c.close })
      expect(close).toHaveAttribute('title', c.close)
      const box = fillFeedback(dialog, c.label, 'x'.repeat(10))
      expect(box).toHaveAttribute('placeholder', c.label)
      expect(within(dialog).getByLabelText(c.pageUrl)).toHaveAttribute(
        'placeholder',
        c.noPage
      )
      expect(within(dialog).getByText(c.urlHelp)).toBeInTheDocument()
      expect(within(dialog).getByText(c.counter)).toBeInTheDocument()
      fireEvent.click(within(dialog).getByRole('button', { name: c.send }))
      expect(
        await within(dialog).findByRole('button', { name: c.sending })
      ).toBeDisabled()
      expect(await screen.findByRole('status')).toHaveTextContent(c.sent)
    })

    it('tells the footer URL guidance for an invalid_page_url answer', async () => {
      await refuse(language, 400, {
        code: 'invalid_page_url',
        message: URL_MESSAGE,
      })
      expect(screen.getByRole('alert')).toHaveTextContent(
        new RegExp(`^${c.invalidUrl}$`)
      )
    })
  }
)

async function refuse(
  language: 'en' | 'zh',
  status: number | null,
  body: Record<string, string> = {}
) {
  if (status === null) fetchMock.mockRejectedValue(new TypeError('offline'))
  else
    fetchMock.mockResolvedValue({
      ok: false,
      status,
      statusText: '',
      json: async () => ({ success: false, ...body }),
    })
  const dialog = openSignedInDialog(COPY[language].title, language)
  fillFeedback(dialog, COPY[language].label, 'hi')
  fireEvent.click(
    within(dialog).getByRole('button', { name: /^(send|发送)$/i })
  )
  await screen.findByRole('alert')
}

describe('refusals in the Chinese footer dialog', () => {
  it.each([
    [
      'the daily limit',
      429,
      {
        code: 'feedback_limit_exceeded',
        message: 'Daily feedback limit reached. Please try again tomorrow.',
      },
      '今天的反馈次数已用完，请明天再试。',
    ],
    [
      'the shared rate limiter',
      429,
      { code: 'too_many_requests', message: 'Too many requests' },
      '操作太频繁，请稍后再试。',
    ],
    [
      'a server error',
      500,
      { message: 'database is locked' },
      '反馈未能发送，请重试。',
    ],
    ['a network failure', null, {}, '反馈未能发送，请重试。'],
  ])('shows the Chinese message for %s', async (_name, status, body, text) => {
    await refuse('zh', status, body)
    expect(screen.getByRole('alert')).toHaveTextContent(new RegExp(`^${text}$`))
  })

  it('keeps the API message for an uncoded 400', async () => {
    await refuse('zh', 400, { message: 'invalid feedback: malformed context' })
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^invalid feedback: malformed context$/
    )
  })

  it('keeps the English sign-in guidance for a 401', async () => {
    await refuse('zh', 401, { error: 'unauthorized' })
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^We couldn't verify your sign-in/
    )
  })
})

describe('FeedbackEntry without copy (the help layout)', () => {
  function openNoCopyDialog() {
    renderWithIntl(
      <FeedbackEntry
        label="Send feedback"
        signInOffered
        contactEmail="a@b.c"
      />,
      'zh'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }))
    return screen.getByRole('dialog', { name: 'Send feedback' })
  }

  it('keeps the English dialogs', () => {
    const dialog = openNoCopyDialog()
    expect(
      within(dialog).getByRole('link', { name: 'Sign in to send feedback' })
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('link', { name: 'a@b.c' })
    ).toBeInTheDocument()
  })

  it('keeps the English signed-in dialog', () => {
    mockAuth = { isLoaded: true, isSignedIn: true }
    const dialog = openNoCopyDialog()
    expect(
      within(dialog).getByRole('textbox', { name: 'Your feedback' })
    ).toBeInTheDocument()
    expect(within(dialog).getByText(COPY.en.intro)).toBeInTheDocument()
  })
})

describe('signed out, global edition', () => {
  it('offers sign-in back to this page and an email, and sends nothing', () => {
    renderWithIntl(<SiteFooter />)
    fireEvent.click(trigger('Send feedback'))
    const dialog = screen.getByRole('dialog')
    expect(
      within(dialog).getByRole('link', { name: 'Sign in to send feedback' })
    ).toHaveAttribute('href', '/sign-in?redirect_url=%2Fzh%2Fprivacy')
    expect(
      within(dialog).getByRole('link', { name: LEGAL.contactEmail })
    ).toHaveAttribute('href', `mailto:${LEGAL.contactEmail}`)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('signed out, China edition', () => {
  it('offers a safe sign-in return with Logto', () => {
    setRuntimeEnv({ EDITION: 'cn' })
    renderWithIntl(<SiteFooter />)
    fireEvent.click(trigger('Send feedback'))
    expect(
      within(screen.getByRole('dialog')).getByRole('link', {
        name: 'Sign in to send feedback',
      })
    ).toHaveAttribute('href', '/sign-in?redirect_url=%2Fzh%2Fprivacy')
  })

  it('offers only the email, with the China contact address and no sign-in link', () => {
    setRuntimeEnv({ EDITION: 'cn', REVIEW_MODE: 'true' })
    renderWithIntl(<SiteFooter />)
    fireEvent.click(trigger('Send feedback'))
    const dialog = screen.getByRole('dialog')
    const links = within(dialog).getAllByRole('link')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAccessibleName(CN_EDITION_PROFILE.contactEmail)
    expect(links[0]).toHaveAttribute(
      'href',
      `mailto:${CN_EDITION_PROFILE.contactEmail}`
    )
    const hrefs = Array.from(
      screen.getByRole('contentinfo').querySelectorAll('a')
    ).map((a) => a.getAttribute('href'))
    expect(hrefs.join(' ')).not.toContain('/sign-in')
  })
})

describe('while auth is loading', () => {
  it('does nothing when clicked', () => {
    mockAuth = { isLoaded: false, isSignedIn: false }
    renderWithIntl(<SiteFooter />)
    fireEvent.click(trigger('Send feedback'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('copying the support address', () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const clipboard = (value: unknown) =>
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value })
  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
    jest.useRealTimers()
  })

  it.each([
    ['en', 'Copy support email', 'Copied'],
    ['zh', '复制客服邮箱', '已复制'],
  ] as const)(
    'copies the visible address and briefly confirms in %s',
    async (language, label, copied) => {
      jest.useFakeTimers()
      const writeText = jest.fn().mockResolvedValue(undefined)
      clipboard({ writeText })
      renderWithIntl(<SiteFooter />, language)
      fireEvent.click(trigger(COPY[language].title))
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: label }))
      )
      expect(writeText).toHaveBeenCalledWith('support@catglish.com')
      expect(screen.getByRole('status')).toHaveTextContent(copied)
      act(() => jest.advanceTimersByTime(1000))
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: label }))
      )
      expect(writeText).toHaveBeenCalledTimes(2)
      act(() => jest.advanceTimersByTime(1999))
      expect(screen.getByRole('status')).toHaveTextContent(copied)
      act(() => jest.advanceTimersByTime(1))
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )
  it.each(['unavailable', 'rejected'])(
    'offers manual copy and retry when clipboard is %s',
    async (failure) => {
      const writeText = jest
        .fn()
        .mockRejectedValueOnce(new Error('denied'))
        .mockResolvedValue(undefined)
      clipboard(failure === 'unavailable' ? undefined : { writeText })
      renderWithIntl(
        <FeedbackEntry
          label="Help feedback"
          signInOffered={false}
          contactEmail="support@catglish.net"
        />,
        'zh'
      )
      fireEvent.click(screen.getByRole('button', { name: 'Help feedback' }))
      const button = screen.getByRole('button', { name: 'Copy support email' })
      fireEvent.click(button)
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'Select the email address and copy it manually.'
        )
      )
      expect(
        screen.getByRole('link', { name: 'support@catglish.net' })
      ).toHaveAttribute('href', 'mailto:support@catglish.net')
      const retry = jest.fn().mockResolvedValue(undefined)
      clipboard({ writeText: retry })
      fireEvent.click(button)
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent('Copied')
      )
      expect(retry).toHaveBeenCalledWith('support@catglish.net')
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )
})

function renderBothEntries() {
  renderWithIntl(
    <>
      <FeedbackEntry
        label="Help feedback"
        signInOffered
        contactEmail="support@catglish.com"
      />
      <SiteFooter />
    </>
  )
}

it.each(['Help feedback', 'Send feedback'])(
  'contains focus and restores it to %s',
  (label) => {
    renderBothEntries()
    const opener = screen.getByRole('button', { name: label })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog')
    const close = within(dialog).getByRole('button', { name: 'Close' })
    const copy = within(dialog).getByRole('button', {
      name: 'Copy support email',
    })
    expect(close).toHaveFocus()
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(copy).toHaveFocus()
    fireEvent.keyDown(copy, { key: 'Tab' })
    expect(close).toHaveFocus()
    fireEvent.click(
      screen.getByRole('button', {
        name: label === 'Help feedback' ? 'Send feedback' : 'Help feedback',
      })
    )
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.keyDown(close, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  }
)

it('opens only one dialog when both entries are activated together', () => {
  renderBothEntries()
  const help = screen.getByRole('button', { name: 'Help feedback' })
  const footer = trigger('Send feedback')
  act(() => {
    help.click()
    footer.click()
  })
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})
