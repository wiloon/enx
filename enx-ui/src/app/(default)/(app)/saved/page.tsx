'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bookmark, ExternalLink, Trash2 } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { apiService } from '@/services/api'
import { apiErrorMessage } from '@/lib/apiErrors'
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

// Links saved from the extension popup (ADR-032): URL and
// title only, newest first.
export default function SavedPagesPage() {
  const queryClient = useQueryClient()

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
            {visiblePages.map((page) => {
              const label = page.title || page.url
              return (
                <li
                  key={page.id}
                  className="flex items-center justify-between gap-4 px-6 py-3 transition-colors hover:bg-muted/50"
                >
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
                    <span className="flex min-w-0 items-center text-xs text-muted-foreground">
                      <span className="truncate">{page.host}</span>
                      <span className="shrink-0 whitespace-pre">
                        {' · Saved '}
                        {formatSavedDate(page.createdAt)}
                      </span>
                    </span>
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${label}`}
                    title={`Delete ${label}`}
                    className="-mr-2.5 text-muted-foreground hover:text-destructive focus-visible:text-destructive"
                    onClick={() => remove(page.id, label)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              )
            })}
          </ul>
        </Card>
      )}

      <UndoRemoveNotice offer={offer} onUndo={undo} />
    </div>
  )
}
