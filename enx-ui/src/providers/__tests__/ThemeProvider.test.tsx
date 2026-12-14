import { act, fireEvent, render, screen } from '@testing-library/react'
import ThemeProvider from '../ThemeProvider'
import ThemeSwitch from '@/components/site/ThemeSwitch'
import { THEME_PREFERENCE_KEY } from '@/lib/themeStorage'

const labels = {
  group: 'Theme',
  light: 'Light',
  dark: 'Dark',
  system: 'System',
}

let systemDark = false
let listeners: Array<() => void> = []

beforeEach(() => {
  systemDark = false
  listeners = []
  localStorage.clear()
  document.documentElement.className = ''
  window.matchMedia = jest.fn().mockImplementation(() => ({
    get matches() {
      return systemDark
    },
    addEventListener: (_: string, fn: () => void) => listeners.push(fn),
    removeEventListener: (_: string, fn: () => void) => {
      listeners = listeners.filter((l) => l !== fn)
    },
  }))
})

const mount = () =>
  render(
    <ThemeProvider>
      <ThemeSwitch name="t" labels={labels} />
    </ThemeProvider>
  )

const isDark = () => document.documentElement.classList.contains('dark')

it('puts .dark on <html> when the user chooses dark, and stores it', () => {
  mount()
  fireEvent.click(screen.getByLabelText('Dark'))
  expect(isDark()).toBe(true)
  expect(localStorage.getItem(THEME_PREFERENCE_KEY)).toBe('dark')
  fireEvent.click(screen.getByLabelText('Light'))
  expect(isDark()).toBe(false)
})

it('follows an OS change live on system, and ignores it on light', () => {
  mount()
  systemDark = true
  act(() => listeners.forEach((l) => l()))
  expect(isDark()).toBe(true)
  fireEvent.click(screen.getByLabelText('Light'))
  expect(listeners).toHaveLength(0)
  systemDark = true
  act(() => listeners.forEach((l) => l()))
  expect(isDark()).toBe(false)
})

it('shows the stored preference as selected', () => {
  localStorage.setItem(THEME_PREFERENCE_KEY, 'dark')
  mount()
  expect(screen.getByLabelText('Dark')).toBeChecked()
})

it('does not rewrite the class on mount', () => {
  document.documentElement.classList.add('dark')
  mount()
  expect(isDark()).toBe(true)
})
