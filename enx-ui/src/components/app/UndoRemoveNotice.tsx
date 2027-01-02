'use client'

import { Button } from '@/components/ui/button'
import type { UndoOffer } from '@/hooks/useUndoableRemove'

export default function UndoRemoveNotice({
  offer,
  onUndo,
}: {
  offer: UndoOffer | null
  onUndo: () => void
}) {
  if (!offer) return null

  return (
    <div
      role="status"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-sm items-center justify-between gap-3 rounded-md border border-border bg-background px-4 py-2 text-sm shadow-lg"
    >
      <span className="min-w-0 truncate">
        Removed <span className="font-medium">{offer.label}</span>
      </span>
      <Button type="button" variant="outline" size="sm" onClick={onUndo}>
        Undo
      </Button>
    </div>
  )
}
