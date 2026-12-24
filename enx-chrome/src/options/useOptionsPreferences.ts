import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { afterRead, openingState } from '@/lib/explanationLanguage'
import {
  fetchPreferences,
  readCachedPreferences,
  refreshPreferences,
  updatePreferences,
  watchCachedPreferences,
  type PreferencesResult,
} from '@/lib/serverPreferences'

type SaveGroup = 'aiWordFallback' | 'sentenceSpanPairs' | 'explanations'
type OptionsChanges = Partial<Record<Exclude<SaveGroup, 'explanations'> | 'explanationLanguageSwitch', boolean>> & {
  explanationLanguage?: string
}
type SaveStatus = { pending: OptionsChanges } | { error: string }

const preferenceScope = () => ({
  pending: new Set<SaveGroup>(),
  publication: 0,
  sequence: 0,
  applied: 0,
  latestRead: 0,
})

export function useOptionsPreferenceState() {
  const [state, setState] = useState(() => openingState(null))
  const [saves, setSaves] = useState<Partial<Record<SaveGroup, SaveStatus>>>({})
  const scope = useRef(preferenceScope())

  useEffect(() => {
    // A return can deliver focus and visibility in separate browser tasks.
    let lastSignal: 'focus' | 'visible' | undefined
    const left = () => { lastSignal = undefined }
    const clearAccount = (read: 'loading' | 'signed-out' = 'loading') => {
      scope.current = preferenceScope()
      setState({ ...openingState(null), read })
      setSaves({})
    }
    const stopWatching = watchCachedPreferences(preferences => {
      if (!preferences) return
      scope.current.publication++
      setState(previous => afterRead(previous, { ok: true, data: preferences }))
    }, () => {
      left()
      clearAccount()
    })
    const opening = scope.current
    const cached = readCachedPreferences(() => opening === scope.current)
    const load = async (read: () => Promise<PreferencesResult>) => {
      const account = scope.current
      const publication = account.publication
      const request = ++account.sequence
      account.latestRead = request
      const result = await read()
      // A publication can supersede the reply's snapshot. The latest read
      // still decides whether the server could be reached.
      const current = () => account === scope.current &&
        request === account.latestRead && request >= account.applied &&
        (!result.ok || publication === account.publication)
      if (!current()) return
      if (!result.ok && result.reason === 'signed-out') {
        clearAccount('signed-out')
        return
      }
      const fallback = account === opening && !result.ok ? await cached : null
      if (!current()) return
      account.applied = request
      setState(previous => afterRead(
        fallback && !previous.preferences ? { ...previous, preferences: fallback } : previous,
        result
      ))
    }
    void cached.then(preferences => {
      if (opening === scope.current && opening.publication === 0) {
        setState(previous => previous.read === 'loading' ? openingState(preferences) : previous)
      }
    })

    const returned = (signal: NonNullable<typeof lastSignal>) => {
      if (lastSignal && lastSignal !== signal) {
        lastSignal = undefined
        return
      }
      // Visibility in an unfocused window is independent of a later focus.
      lastSignal = signal === 'visible' && !document.hasFocus() ? undefined : signal
      void load(refreshPreferences)
    }
    const focus = () => returned('focus')
    const visibility = () => document.visibilityState === 'visible' ? returned('visible') : left()
    window.addEventListener('blur', left)
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', visibility)
    void load(fetchPreferences)
    return () => {
      scope.current = preferenceScope()
      stopWatching()
      window.removeEventListener('blur', left)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])

  const save = async (group: SaveGroup, changes: OptionsChanges) => {
    const account = scope.current
    if (account.pending.has(group)) return
    account.pending.add(group)
    const request = ++account.sequence
    const publication = account.publication
    setSaves(previous => ({ ...previous, [group]: { pending: changes } }))
    const result = await updatePreferences(changes)
    if (account !== scope.current) return
    account.pending.delete(group)
    setSaves(previous => ({
      ...previous,
      [group]: result.ok ? undefined : { error: result.error },
    }))
    if (result.ok && publication === account.publication && request >= account.applied) {
      account.applied = request
      setState(previous => afterRead(previous, result))
    }
  }
  return { state, saves, save }
}

export const OptionsPreferencesContext = createContext<ReturnType<typeof useOptionsPreferenceState> | null>(null)

export function useOptionsPreferences() {
  const preferences = useContext(OptionsPreferencesContext)
  if (!preferences) throw new Error('OptionsPreferencesProvider is required')
  return preferences
}
