import { setRuntimeEnv } from '@/test/runtimeEnv'
import { screen, within } from '@testing-library/react'
import { CN_EDITION_PROFILE } from '@/lib/cnEdition'
import { renderWithIntl } from '@/test-utils/intl'
import SiteFooter from '../SiteFooter'

// The footer's feedback entry reads the router and the auth context.
jest.mock('next/navigation', () =>
  jest.requireActual('@/test-utils/navigation')
)
jest.mock('@/auth/context', () =>
  jest.requireActual('@/test-utils/signedOutAuth')
)

beforeEach(() => setRuntimeEnv({ EDITION: 'cn', REVIEW_MODE: 'true' }))
afterEach(() => setRuntimeEnv({}))

const YEAR = new Date().getFullYear()
const RECORD_LINE = `星钺英语阅读 · © ${YEAR} 星钺（大连）科技有限公司 · 辽ICP备2026029069号-1`

describe.each(['en', 'zh'] as const)(
  'SiteFooter with the China profile (%s page)',
  (language) => {
    it('shows the registered names and the ICP record as one line, linked to MIIT', () => {
      const { container } = renderWithIntl(
        <SiteFooter profile={CN_EDITION_PROFILE} />,
        language
      )
      const footer = screen.getByRole('contentinfo')
      expect(footer.textContent).toContain(RECORD_LINE)
      expect(
        within(footer).getByRole('link', { name: '辽ICP备2026029069号-1' })
      ).toHaveAttribute('href', 'https://beian.miit.gov.cn/')
      expect(container.textContent).not.toContain('© ' + YEAR + ' Catglish')
    })

    it('keeps the brand, pricing, legal and GitHub links and drops store, app and help', () => {
      renderWithIntl(<SiteFooter profile={CN_EDITION_PROFILE} />, language)
      const footer = screen.getByRole('contentinfo')
      expect(footer).toHaveTextContent('Catglish')
      const hrefs = within(footer)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href'))
      expect(hrefs).toEqual(
        expect.arrayContaining([
          language === 'en' ? '/pricing' : '/zh/pricing',
          language === 'en' ? '/privacy' : '/zh/privacy',
          'https://github.com/wiloon/enx',
        ])
      )
      expect(hrefs.join(' ')).not.toMatch(/chromewebstore|\/app|\/help/)
    })
  }
)

it('keeps the theme selector hidden on the default release', () => {
  renderWithIntl(<SiteFooter profile={null} />)

  expect(screen.queryByRole('radiogroup', { name: 'Theme' })).toBeNull()
})

describe('the public-security record', () => {
  it('is absent while the profile has none', () => {
    renderWithIntl(<SiteFooter profile={CN_EDITION_PROFILE} />)
    const footer = screen.getByRole('contentinfo')
    expect(footer.textContent).not.toContain('公网安备')
    expect(footer.querySelector('img')).toBeNull()
  })

  it('shows the number, a badge and the query link once supplied', () => {
    renderWithIntl(
      <SiteFooter
        profile={{
          ...CN_EDITION_PROFILE,
          publicSecurityRecord: {
            number: '浙公网安备 33010002000001号',
            code: '33010002000001',
          },
        }}
      />
    )
    const footer = screen.getByRole('contentinfo')
    expect(footer.textContent).toContain(
      `${RECORD_LINE} · 浙公网安备 33010002000001号`
    )
    const link = within(footer).getByRole('link', {
      name: /浙公网安备 33010002000001号/,
    })
    expect(link).toHaveAttribute(
      'href',
      'https://beian.mps.gov.cn/#/query/webSearch?code=33010002000001'
    )
    expect(link.querySelector('img')).toHaveAttribute(
      'src',
      '/landing/public-security-badge.svg'
    )
  })
})
