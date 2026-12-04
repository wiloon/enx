import { render } from '@testing-library/react'
import ServerLanguageSync from '../ServerLanguageSync'
import { renderWithIntl } from '@/test-utils/intl'

const refresh = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}))

beforeEach(() => refresh.mockClear())

// A client navigation into an auth route (Clerk's redirect from /app) keeps
// the root layout of the page it left, so the document and Clerk still speak
// that page's language while the page itself is rendered in the right one.
describe('ServerLanguageSync', () => {
  it('re-renders the route when the layout language differs from the page’s', () => {
    renderWithIntl(<ServerLanguageSync language="zh" />, 'en')
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('leaves the route alone when they agree', () => {
    renderWithIntl(<ServerLanguageSync language="zh" />, 'zh')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('renders nothing', () => {
    const { container } = render(<div />)
    renderWithIntl(<ServerLanguageSync language="en" />, 'en')
    expect(container.textContent).toBe('')
  })
})
