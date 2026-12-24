import type { ReactNode } from 'react'
import { OptionsPreferencesContext, useOptionsPreferenceState } from './useOptionsPreferences'

export function OptionsPreferencesProvider({ children }: { children: ReactNode }) {
  const preferences = useOptionsPreferenceState()
  return (
    <OptionsPreferencesContext.Provider value={preferences}>
      {children}
    </OptionsPreferencesContext.Provider>
  )
}
