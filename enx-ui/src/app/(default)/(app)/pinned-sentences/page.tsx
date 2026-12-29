'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { useAuthContext } from '@/auth/context'
import PageHeader from '@/components/app/PageHeader'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { apiService } from '@/services/api'
import type { PinnedSentence } from '@/types'

export default function PinnedSentencesPage() {
  const { subject } = useAuthContext()
  return subject ? (
    <PinnedSentencesLibrary key={subject} subject={subject} />
  ) : null
}

function PinnedSentencesLibrary({ subject }: { subject: string }) {
  const queryClient = useQueryClient()
  const queryKey = ['pinned-sentences', subject]
  const {
    data: pins,
    isPending,
    isError,
  } = useQuery({
    queryKey,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await apiService.listPinnedSentences(signal)
      if (response.success && Array.isArray(response.data?.pins))
        return response.data.pins
      if (response.status === 403 && response.code === 'disabled') return null
      throw new Error('Could not load pinned sentences.')
    },
  })

  const books = new Map<string, PinnedSentence[]>()
  for (const pin of pins ?? []) {
    const group = books.get(pin.bookKey)
    if (group) group.push(pin)
    else books.set(pin.bookKey, [pin])
  }

  const message = isPending
    ? 'Loading pinned sentences…'
    : isError
      ? 'Could not load pinned sentences.'
      : pins === null
        ? 'Pinned sentences are unavailable on this deployment.'
        : 'No pinned sentences yet.'

  return (
    <div className="container mx-auto max-w-2xl space-y-6 p-6 md:p-8">
      <PageHeader
        title="Pinned Sentences"
        description="Review your pinned sentences and return to their sources."
      />
      {books.size ? (
        Array.from(books, ([bookKey, group]) => (
          <section key={bookKey} aria-label={bookKey}>
            <Card className="gap-0 py-0">
              <h2 className="border-b border-border bg-brand/5 px-6 py-3 text-sm font-medium text-muted-foreground [overflow-wrap:anywhere]">
                {bookKey}
              </h2>
              <ul className="divide-y divide-border">
                {group.map((pin) => (
                  <PinRow
                    key={pin.id}
                    pin={pin}
                    onRemoved={() =>
                      queryClient.setQueryData<PinnedSentence[]>(
                        queryKey,
                        (current) => current?.filter(({ id }) => id !== pin.id)
                      )
                    }
                  />
                ))}
              </ul>
            </Card>
          </section>
        ))
      ) : (
        <Card className="py-0">
          <p
            role={isError ? 'alert' : 'status'}
            className={`px-6 py-4 text-sm ${isError ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {message}
          </p>
        </Card>
      )}
    </div>
  )
}

function PinRow({
  pin: { id, anchor },
  onRemoved,
}: {
  pin: PinnedSentence
  onRemoved: () => void
}) {
  const [removal, setRemoval] = useState<'idle' | 'pending' | 'failed'>('idle')
  const lifetime = useRef<AbortController>(null)
  // Rows unmount at the account boundary, even if the new account has the same pin ID.
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])

  async function remove() {
    const signal = lifetime.current?.signal
    if (!signal || signal.aborted) return
    setRemoval('pending')
    const response = await apiService.deletePinnedSentence(id, signal)
    if (signal.aborted) return
    if (response.success) onRemoved()
    else setRemoval('failed')
  }

  return (
    <li className="px-6 py-4 [overflow-wrap:anywhere]">
      <div className="flex items-start justify-between gap-3">
        <a
          href={anchor.sourceUrl}
          referrerPolicy="no-referrer"
          className="font-medium text-brand hover:underline active:opacity-80"
        >
          {anchor.sentence}
        </a>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 text-destructive hover:text-destructive"
          aria-label="Remove pinned sentence"
          title="Remove pinned sentence"
          disabled={removal === 'pending'}
          onClick={() => void remove()}
        >
          <Trash2 />
        </Button>
      </div>
      {removal === 'failed' && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          Could not remove the pin. Try again.
        </p>
      )}
    </li>
  )
}
