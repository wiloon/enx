'use client'

import SegmentedControl from '@/components/app/stats/SegmentedControl'
import type { ThemePreference } from '@/lib/theme'
import { useThemePreference } from '@/providers/ThemeProvider'

export type ThemeSwitchLabels = {
  group: string
  light: string
  dark: string
  system: string
}

// The three-way theme control (ADR-087 Decision 3), shared by the site footer
// and /settings. The labels come from the caller: the footer's from its
// message files, /settings' literal English.
export default function ThemeSwitch({
  name,
  labels,
  disabled = false,
}: {
  name: string
  labels: ThemeSwitchLabels
  disabled?: boolean
}) {
  const { preference, setPreference } = useThemePreference()
  const options: { value: ThemePreference; label: string }[] = [
    { value: 'light', label: labels.light },
    { value: 'dark', label: labels.dark },
    { value: 'system', label: labels.system },
  ]
  return (
    <SegmentedControl
      name={name}
      label={labels.group}
      value={disabled ? 'light' : preference}
      disabled={disabled}
      options={options}
      onChange={setPreference}
    />
  )
}
