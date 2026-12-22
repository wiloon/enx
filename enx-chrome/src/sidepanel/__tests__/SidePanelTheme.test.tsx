// ADR-087 Decision 6: the original sentence's review underlines follow the side
// panel's own theme -- the dark palette in a dark panel, rewritten live.

import { act, render, waitFor } from '@testing-library/react'

jest.mock('@/config/env', () => ({
  config: { frontendBaseUrl: 'http://localhost:3000' },
}))
jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))

import { THEME_PREFERENCE_KEY } from '@/config/preferences'
import { startPageTheme } from '@/lib/pageTheme'
import { reviewBucketHighlightCss } from '@/lib/wordHighlight'
import { installPanelHistoryChrome } from '@/test/installPanelHistoryChrome'
import SidePanel from '../SidePanel'

let panelChrome: ReturnType<typeof installPanelHistoryChrome>

const highlightStyle = () =>
  document.head.querySelector('style[data-enx-highlight-styles]')!
    .textContent ?? ''

const storeTheme = (preference: string) =>
  act(async () => {
    panelChrome.fireStorageChange(
      {
        [THEME_PREFERENCE_KEY]: {
          newValue: { preference, updatedAt: 1 },
        },
      },
      'local'
    )
  })

beforeEach(() => {
  panelChrome = installPanelHistoryChrome()
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
})

it('switches the highlight style between the light and dark sets', async () => {
  const page = startPageTheme()
  await page.ready
  try {
    render(<SidePanel />)
    await waitFor(() =>
      expect(highlightStyle()).toContain(reviewBucketHighlightCss('light'))
    )

    await storeTheme('dark')
    expect(highlightStyle()).toContain(reviewBucketHighlightCss('dark'))
    expect(highlightStyle()).not.toContain(reviewBucketHighlightCss('light'))
    // The anchor and pair washes stay, painted from the theme tokens.
    expect(highlightStyle()).toContain('::highlight(enx-sp-anchor)')
    expect(highlightStyle()).toContain('::highlight(enx-sp-pair)')

    await storeTheme('light')
    expect(highlightStyle()).toContain(reviewBucketHighlightCss('light'))
  } finally {
    page.stop()
  }
})
