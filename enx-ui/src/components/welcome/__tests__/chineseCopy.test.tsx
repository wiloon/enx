import { render, screen } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import InstallWalkthrough from '../InstallWalkthrough'
import { RECOMMENDED_SITES } from '@/lib/recommendedSites'
import en from '../../../../messages/en.json'
import zh from '../../../../messages/zh.json'

// Chinese copy that the finished view and the carousel show or announce.

describe('Chinese welcome copy', () => {
  it.each([
    ['en', en],
    ['zh', zh],
  ] as const)(
    'has a %s description for every recommended site',
    (_language, messages) => {
      for (const site of RECOMMENDED_SITES) {
        const text = (
          messages.Welcome.siteDescriptions as Record<string, string>
        )[site.name]
        expect(text).toBeTruthy()
      }
      expect(zh.Welcome.siteDescriptions.InfoQ).not.toBe(
        RECOMMENDED_SITES[0].description
      )
    }
  )

  it('announces the install walkthrough as a carousel in Chinese', () => {
    render(
      <NextIntlClientProvider locale="zh" messages={zh}>
        <InstallWalkthrough />
      </NextIntlClientProvider>
    )
    expect(screen.getByLabelText('安装方法')).toHaveAttribute(
      'aria-roledescription',
      '轮播'
    )
  })

  it('names the English control and its Chinese gloss on first use', () => {
    expect(zh.InstallWalkthrough.addCaption).toContain(
      'Add extension（添加扩展程序）'
    )
    expect(zh.Welcome.enhancedProtectionNote).toContain('Enhanced protection')
    expect(zh.Welcome.enableHelp).toContain('用 {site} 阅读')
  })
})
