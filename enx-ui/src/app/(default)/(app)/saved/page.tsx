'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { Bookmark, ExternalLink, Pencil, Trash2 } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { apiService } from '@/services/api'
import { apiErrorMessage } from '@/lib/apiErrors'
import { validateSavedLinkTitle } from '@/lib/savedLinkTitle'
import type { SavedPage } from '@/types'
import { AppDestinations } from '../../../../../messages/en.json'
import PageHeader from '@/components/app/PageHeader'
import UndoRemoveNotice from '@/components/app/UndoRemoveNotice'
import { useUndoableRemove } from '@/hooks/useUndoableRemove'

const loadError = 'Failed to load saved links'

function formatSavedDate(createdAt: string): string {
  return new Date(createdAt).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function savedLinkError(message: string): string {
  if (message === 'saved page not found') return 'Saved link not found'

  for (const [legacy, updated] of [
    ['Could not load saved pages.', 'Could not load saved links.'],
    ['Could not update the page.', 'Could not update the link.'],
    ['Could not delete the page.', 'Could not delete the link.'],
  ] as const) {
    // Match the legacy sentence with or without the API client's support hint.
    if (
      message === legacy ||
      message === apiErrorMessage(500, { message: legacy })
    ) {
      return updated + message.slice(legacy.length)
    }
  }
  return message
}

type RenameOutcome =
  | { status: 'saved' }
  | { status: 'ignored' }
  | { status: 'error'; error: string }

interface PendingRenameStore {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => ReadonlySet<string>
  rename: (id: string, title: string) => Promise<RenameOutcome>
}

// Keep in-flight rename IDs per QueryClient so navigating away and back to
// /saved before a PATCH settles still blocks repeat PATCH or DELETE calls on
// that link.
const renameStoresByClient = new WeakMap<QueryClient, PendingRenameStore>()

function getPendingRenameStore(queryClient: QueryClient): PendingRenameStore {
  const existing = renameStoresByClient.get(queryClient)
  if (existing) return existing

  let pendingIds: ReadonlySet<string> = new Set()
  const listeners = new Set<() => void>()
  const updatePending = (mutate: (next: Set<string>) => void) => {
    const next = new Set(pendingIds)
    mutate(next)
    pendingIds = next
    listeners.forEach((listener) => listener())
  }

  const store: PendingRenameStore = {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => pendingIds,
    rename: async (id, title) => {
      if (pendingIds.has(id)) return { status: 'ignored' }
      updatePending((next) => next.add(id))
      try {
        const resp = await apiService.updateSavedPageTitle(id, title)
        if (!resp.success || !resp.data?.page) {
          return {
            status: 'error',
            error: savedLinkError(resp.error || 'Failed to rename the link'),
          }
        }
        const updated = resp.data.page
        // Cancel any in-flight list fetch started before the PATCH so its late
        // response cannot overwrite the confirmed title; update the existing
        // row only so a row already removed by delete is not put back.
        await queryClient.cancelQueries({ queryKey: ['saved-pages'] })
        queryClient.setQueryData<SavedPage[]>(['saved-pages'], (pages) =>
          pages?.map((p) => (p.id === updated.id ? updated : p))
        )
        return { status: 'saved' }
      } finally {
        updatePending((next) => next.delete(id))
      }
    },
  }

  renameStoresByClient.set(queryClient, store)
  return store
}

interface SavedLinkRowProps {
  page: SavedPage
  isSaving: boolean
  onRemove: (id: string, label: string) => void
  onRename: (id: string, title: string) => Promise<RenameOutcome>
}

function SavedLinkRow({
  page,
  isSaving,
  onRemove,
  onRename,
}: SavedLinkRowProps) {
  const [isEditing, setIsEditing] = useState(false)
  const [draft, setDraft] = useState(page.title)
  const [saveError, setSaveError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const inputRef = useRef<HTMLInputElement>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const shouldRestoreFocusRef = useRef(false)

  const label = page.title || page.url

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (isEditing) {
      inputRef.current?.focus()
    } else if (shouldRestoreFocusRef.current) {
      shouldRestoreFocusRef.current = false
      editButtonRef.current?.focus()
    }
  }, [isEditing])

  const startEditing = () => {
    if (isSaving) return
    setDraft(page.title)
    setSaveError(null)
    setIsEditing(true)
  }

  const cancelEditing = () => {
    if (isSaving) return
    shouldRestoreFocusRef.current = true
    setSaveError(null)
    setIsEditing(false)
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (isSaving) return

    const result = validateSavedLinkTitle(draft, page.title)
    if (result.kind === 'invalid') {
      setSaveError(result.error)
      return
    }
    if (result.kind === 'unchanged') {
      shouldRestoreFocusRef.current = true
      setSaveError(null)
      setIsEditing(false)
      return
    }

    setSaveError(null)
    const outcome = await onRename(page.id, result.title)
    if (!mountedRef.current) return
    if (outcome.status === 'error') {
      setSaveError(outcome.error)
      return
    }
    if (outcome.status === 'saved') {
      shouldRestoreFocusRef.current = true
      setIsEditing(false)
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLFormElement>) => {
    // Skip Escape presses that are dismissing an IME candidate rather than
    // cancelling the inline title editor.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      cancelEditing()
    }
  }

  const metaLine = (
    <span className="flex min-w-0 items-center text-xs text-muted-foreground">
      <span className="truncate">{page.host}</span>
      <span className="shrink-0 whitespace-pre">
        {' · Saved '}
        {formatSavedDate(page.createdAt)}
      </span>
    </span>
  )

  return (
    <li className="flex items-center justify-between gap-4 px-6 py-3 transition-colors hover:bg-muted/50">
      {isEditing ? (
        <form
          onSubmit={handleSubmit}
          onKeyDown={handleKeyDown}
          className="min-w-0 flex-1 space-y-1.5"
        >
          <div className="flex items-center gap-2">
            <Input
              ref={inputRef}
              type="text"
              aria-label="Link title"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                if (saveError) setSaveError(null)
              }}
              readOnly={isSaving}
              aria-invalid={saveError ? true : undefined}
              className="h-8 flex-1"
            />
            <Button type="submit" size="sm" disabled={isSaving}>
              {isSaving ? 'Saving…' : 'Save'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSaving}
              onClick={cancelEditing}
            >
              Cancel
            </Button>
          </div>
          {saveError && (
            <p role="alert" className="text-xs text-destructive">
              {saveError}
            </p>
          )}
          {metaLine}
        </form>
      ) : (
        <a
          href={page.url}
          target="_blank"
          rel="noreferrer"
          className="group min-w-0 flex-1 rounded-sm outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:opacity-70"
        >
          <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-brand">
            <span className="truncate underline-offset-4 group-hover:underline">
              {label}
            </span>
            <ExternalLink
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          </span>
          {metaLine}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
      <div className="flex shrink-0 items-center">
        {!isEditing && (
          <Button
            ref={editButtonRef}
            type="button"
            variant="ghost"
            size="icon"
            disabled={isSaving}
            aria-label={`Rename ${label}`}
            title={`Rename ${label}`}
            className="text-muted-foreground hover:text-foreground focus-visible:text-foreground"
            onClick={startEditing}
          >
            <Pencil aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={isSaving}
          aria-label={`Delete ${label}`}
          title={`Delete ${label}`}
          className="-mr-2.5 text-muted-foreground hover:text-destructive focus-visible:text-destructive"
          onClick={() => {
            if (!isSaving) onRemove(page.id, label)
          }}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    </li>
  )
}

// Links saved from the extension popup (ADR-032): URL and
// title only, newest first.
export default function SavedPagesPage() {
  const queryClient = useQueryClient()
  const renameStore = getPendingRenameStore(queryClient)
  const pendingRenames = useSyncExternalStore(
    renameStore.subscribe,
    renameStore.getSnapshot,
    renameStore.getSnapshot
  )

  const {
    offer,
    isHidden,
    remove,
    undo,
    error: actionError,
  } = useUndoableRemove({
    scope: 'saved-pages',
    commit: async (id) => {
      const resp = await apiService.deleteSavedPage(id)
      return resp.success
        ? { ok: true }
        : {
            ok: false,
            error: savedLinkError(resp.error || 'Failed to delete the link'),
          }
    },
    onSuccess: async (id) => {
      // Cancel any in-flight list fetch started before the DELETE so its late
      // response cannot put the deleted link back into the cache.
      await queryClient.cancelQueries({ queryKey: ['saved-pages'] })
      queryClient.setQueryData<SavedPage[]>(['saved-pages'], (pages) =>
        pages?.filter((p) => p.id !== id)
      )
    },
  })

  const handleRemove = (id: string, label: string) => {
    if (renameStore.getSnapshot().has(id)) return
    remove(id, label)
  }

  const { data, isLoading, error } = useQuery({
    queryKey: ['saved-pages'],
    queryFn: async () => {
      const resp = await apiService.listSavedPages()
      if (resp.success && resp.data) return resp.data.pages
      throw new Error(savedLinkError(resp.error || loadError))
    },
  })

  const visiblePages = data?.filter((page) => !isHidden(page.id))

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6 md:p-8">
      <PageHeader
        title={AppDestinations.savedPages}
        description="Links you saved to read later. We keep the link and title, not the article."
      />

      {isLoading && (
        <div className="py-8 text-center text-sm text-muted-foreground">
          Loading…
        </div>
      )}

      {error && (
        <div className="py-8 text-center text-sm text-destructive">
          {error instanceof Error ? error.message : loadError}
        </div>
      )}

      {actionError && (
        <div role="alert" className="text-sm text-destructive">
          {actionError}
        </div>
      )}

      {visiblePages && visiblePages.length === 0 && (
        <div className="flex flex-col items-center rounded-lg border border-dashed px-6 py-12 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-brand/10 text-brand">
            <Bookmark className="size-5" aria-hidden="true" />
          </div>
          <p className="mt-4 font-medium">No saved links yet</p>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            On a page you want to keep, open the Catglish extension and choose
            &ldquo;Save this link&rdquo;.
          </p>
        </div>
      )}

      {visiblePages && visiblePages.length > 0 && (
        <Card className="overflow-hidden py-0">
          <ul className="divide-y divide-border">
            {visiblePages.map((page) => (
              <SavedLinkRow
                key={page.id}
                page={page}
                isSaving={pendingRenames.has(page.id)}
                onRemove={handleRemove}
                onRename={renameStore.rename}
              />
            ))}
          </ul>
        </Card>
      )}

      <UndoRemoveNotice offer={offer} onUndo={undo} />
    </div>
  )
}
