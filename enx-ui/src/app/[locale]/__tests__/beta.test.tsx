import { screen, within } from '@testing-library/react'
import BetaPage from '../beta/page'
import { renderWithIntl } from '@/test-utils/intl'
import { LEGAL } from '@/lib/legal'

// SiteHeader renders HeaderAuthLinks, which reads the auth context.
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({ isLoaded: true, isSignedIn: false }),
}))

jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: () => 'not-installed',
}))

jest.mock('next/navigation', () =>
  jest.requireActual('@/test-utils/navigation')
)

const renderBeta = async (locale: 'en' | 'zh') => {
  const ui = await BetaPage({ params: Promise.resolve({ locale }) } as never)
  return renderWithIntl(ui, locale)
}

const COPY = {
  en: {
    headings: [
      'What the beta is',
      'What you get when you join',
      'How to send feedback',
      'How feedback is rewarded',
      'Who can join',
    ],
    title: 'Catglish Beta',
    credits: /A month's worth of Pro credits/,
    noExpiry: /They never expire/,
    badge: /A Beta Tester badge shows on your account/,
    same: /Everyone who joins gets the same, whether or not they already subscribe/,
    reward: [
      /active beta members/,
      /Once a month/,
      /We decide whether to award credits and how many, up to 300 credits per tester each month/,
      /Bonus credits never expire/,
      /change or end the program at any time. You keep any credits already awarded/,
    ],
    channels: [
      /“Send feedback” in the extension's toolbar popup/,
      /“Send feedback” in the website's account menu/,
      /Email/,
    ],
  },
  zh: {
    headings: [
      '内测是什么',
      '加入后你能获得什么',
      '如何提交反馈',
      '反馈如何获得奖励',
      '谁可以加入',
    ],
    title: 'Catglish 内测',
    credits: /相当于一个月的 Pro 积分/,
    noExpiry: /永不过期/,
    badge: /你的账户会显示 Beta Tester 徽章/,
    same: /所有加入的人获得的内容都一样，无论是否已经订阅/,
    reward: [
      /活跃内测成员/,
      /每月一次/,
      /每位测试者每月最多 300 积分/,
      /额外积分永不过期/,
      /随时调整或终止该计划。已发放的积分你仍然保留/,
    ],
    channels: [
      /工具栏弹窗中的“Send feedback”/,
      /账户菜单中的“Send feedback”/,
      /发送邮件/,
    ],
  },
} as const

describe.each(['en', 'zh'] as const)('the beta page (%s)', (locale) => {
  const copy = COPY[locale]

  it('is one <main> in the page language with the title and the five sections in order', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')

    expect(main).toHaveAttribute('lang', locale)
    expect(
      within(main).getByRole('heading', { level: 1, name: copy.title })
    ).toBeInTheDocument()
    expect(
      within(main)
        .getAllByRole('heading', { level: 2 })
        .map((h) => h.textContent)
    ).toEqual(copy.headings)
  })

  it('explains the join credits and the feedback reward rules', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')

    expect(main).toHaveTextContent(copy.credits)
    expect(main).toHaveTextContent(copy.noExpiry)
    expect(main).toHaveTextContent(copy.badge)
    expect(main).toHaveTextContent(copy.same)
    for (const rule of copy.reward) expect(main).toHaveTextContent(rule)
  })

  it('lists the feedback channels in order, ending with the support mailto link', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')

    const items = within(main).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    copy.channels.forEach((channel, i) =>
      expect(items[i]).toHaveTextContent(channel)
    )
    expect(
      within(items[2]).getByRole('link', { name: LEGAL.contactEmail })
    ).toHaveAttribute('href', `mailto:${LEGAL.contactEmail}`)
  })

  it('carries no number but the monthly feedback cap', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')

    expect(main.textContent?.match(/\d+/g)).toEqual(['300'])
  })
})
