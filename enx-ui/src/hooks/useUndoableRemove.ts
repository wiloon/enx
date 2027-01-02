'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

// How long a removed item can still be brought back with Undo before the
// removal is sent to the server.
export const UNDO_REMOVE_MS = 5_000

export interface UndoOffer {
  id: string
  label: string
}

export type UndoRemoveResult = { ok: true } | { ok: false; error: string }

interface RemoveStoreSnapshot {
  inFlight: ReadonlySet<string>
  error: string | null
}

interface RemoveStore {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => RemoveStoreSnapshot
  startDelete: (
    id: string,
    commit: (id: string) => Promise<UndoRemoveResult>,
    onSuccess: (id: string) => void | Promise<void>
  ) => Promise<void>
  clearError: () => void
}

const storesByClient = new WeakMap<QueryClient, Map<string, RemoveStore>>()

function createRemoveStore(): RemoveStore {
  let snapshot: RemoveStoreSnapshot = {
    inFlight: new Set<string>(),
    error: null,
  }
  const listeners = new Set<() => void>()

  const emit = (next: RemoveStoreSnapshot) => {
    snapshot = next
    for (const listener of listeners) listener()
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot() {
      return snapshot
    },
    async startDelete(id, commit, onSuccess) {
      if (snapshot.inFlight.has(id)) return

      const withId = new Set(snapshot.inFlight)
      withId.add(id)
      emit({ ...snapshot, inFlight: withId })

      let result: UndoRemoveResult
      try {
        result = await commit(id)
      } catch (err) {
        result = {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to remove item',
        }
      }

      try {
        if (result.ok) {
          await onSuccess(id)
        }
      } finally {
        const withoutId = new Set(snapshot.inFlight)
        withoutId.delete(id)
        emit({
          inFlight: withoutId,
          error: result.ok ? snapshot.error : result.error,
        })
      }
    },
    clearError() {
      if (snapshot.error === null) return
      emit({ ...snapshot, error: null })
    },
  }
}

function getRemoveStore(queryClient: QueryClient, scope: string): RemoveStore {
  let byScope = storesByClient.get(queryClient)
  if (!byScope) {
    byScope = new Map()
    storesByClient.set(queryClient, byScope)
  }
  let store = byScope.get(scope)
  if (!store) {
    store = createRemoveStore()
    byScope.set(scope, store)
  }
  return store
}

export interface UseUndoableRemoveOptions {
  scope: string
  commit: (id: string) => Promise<UndoRemoveResult>
  onSuccess: (id: string) => void | Promise<void>
  delayMs?: number
}

// Delays a destructive removal so the user can Undo it for a few seconds.
// Once the timer fires, another row is removed, or the route unmounts, the
// offer is consumed first and its DELETE is sent once; the row stays hidden
// per QueryClient while that DELETE is unresolved.
export function useUndoableRemove({
  scope,
  commit,
  onSuccess,
  delayMs = UNDO_REMOVE_MS,
}: UseUndoableRemoveOptions) {
  const queryClient = useQueryClient()
  const store = getRemoveStore(queryClient, scope)
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  )

  const [offer, setOffer] = useState<UndoOffer | null>(null)
  const offerRef = useRef<UndoOffer | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const commitRef = useRef(commit)
  const onSuccessRef = useRef(onSuccess)
  useEffect(() => {
    commitRef.current = commit
    onSuccessRef.current = onSuccess
  }, [commit, onSuccess])

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const consumeAndCommit = useCallback(
    (fromUnmount = false) => {
      const current = offerRef.current
      if (!current) return
      offerRef.current = null
      clearTimer()
      if (!fromUnmount) setOffer(null)
      void store.startDelete(
        current.id,
        commitRef.current,
        onSuccessRef.current
      )
    },
    [clearTimer, store]
  )

  // Leaving the page ends the undo offer, not the removal.
  useEffect(
    () => () => {
      consumeAndCommit(true)
    },
    [consumeAndCommit]
  )

  const remove = useCallback(
    (id: string, label: string) => {
      store.clearError()
      if (offerRef.current) {
        if (offerRef.current.id === id) return
        consumeAndCommit()
      }
      if (store.getSnapshot().inFlight.has(id)) return

      const next: UndoOffer = { id, label }
      offerRef.current = next
      setOffer(next)
      clearTimer()
      timerRef.current = setTimeout(() => consumeAndCommit(), delayMs)
    },
    [clearTimer, consumeAndCommit, delayMs, store]
  )

  const undo = useCallback(() => {
    clearTimer()
    offerRef.current = null
    setOffer(null)
  }, [clearTimer])

  const isHidden = useCallback(
    (id: string) => offer?.id === id || snapshot.inFlight.has(id),
    [offer, snapshot.inFlight]
  )

  const clearError = useCallback(() => store.clearError(), [store])

  return {
    offer,
    isHidden,
    remove,
    undo,
    error: snapshot.error,
    clearError,
  }
}
