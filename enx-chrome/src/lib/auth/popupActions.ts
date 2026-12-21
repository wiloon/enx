import { useCallback, useEffect, useRef, useState } from 'react'

export type AuthAction = 'observe' | 'signIn' | 'signOut'

// Provider-owned action lifetime survives a change to the auth gate's children.
export function usePopupActions() {
  const active = useRef<{ action: AuthAction } | null>(null)
  const [pending, setPending] = useState<AuthAction | null>(null)
  const [failed, setFailed] = useState<AuthAction | null>(null)
  useEffect(
    () => () => {
      active.current = null
    },
    []
  )

  const run = useCallback(
    async (action: AuthAction, operation: () => Promise<void>) => {
      if (active.current) return
      const request = { action }
      active.current = request
      setPending(action)
      setFailed(null)
      try {
        await operation()
      } catch {
        if (active.current === request) setFailed(action)
      } finally {
        if (active.current === request) {
          active.current = null
          setPending(null)
        }
      }
    },
    []
  )

  const settleObservation = useCallback((accountChanged: boolean) => {
    if (
      active.current &&
      (accountChanged || active.current.action === 'observe')
    ) {
      active.current = null
      setPending(null)
    }
  }, [])
  return { pending, failed, run, setFailed, settleObservation }
}
