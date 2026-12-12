'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePathname } from 'next/navigation'
import { X } from 'lucide-react'
import FeedbackDialog from '@/components/app/FeedbackDialog'
import FeedbackSentToast from '@/components/app/FeedbackSentToast'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/hooks/useAuth'
import { useEscapeKey } from '@/hooks/useEscapeKey'
import type { FeedbackCopy } from '@/lib/feedback'

let dialogOpen = false

// The footer's "Send feedback" (ADR-076 Decision 10). Signed in, it opens the
// account menu's FeedbackDialog; signed out, nothing goes to enx-api and a
// small dialog offers sign-in (when the deployment has a sign-in route) and
// email. While auth is loading the click does nothing, so the signed-out
// dialog never flashes for a signed-in visitor.
export default function FeedbackEntry({
  label,
  signInOffered,
  contactEmail,
  copy,
}: {
  label: string
  signInOffered: boolean
  contactEmail: string
  // The localised copy of the dialogs and the toast; without it they are
  // English (the help layout's entry).
  copy?: FeedbackCopy
}) {
  const { isLoading, isAuthenticated } = useAuth()
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState(false)
  const close = () => setOpen(false)

  // The page has several triggers (help page end, footer); a modal dialog
  // leaves the others keyboard-reachable, so only one may be open at a time.
  useEffect(() => {
    if (!open) return
    dialogOpen = true
    return () => {
      dialogOpen = false
    }
  }, [open])

  return (
    <>
      <button
        type="button"
        className="hover:text-foreground"
        onClick={() => {
          if (!isLoading && !dialogOpen) setOpen(true)
        }}
      >
        {label}
      </button>
      {open && isAuthenticated && (
        <FeedbackDialog
          copy={copy}
          onClose={close}
          onSent={() => {
            setOpen(false)
            setSent(true)
          }}
        />
      )}
      {open && !isAuthenticated && (
        <SignedOutDialog
          onClose={close}
          signInHref={
            signInOffered
              ? `/sign-in?redirect_url=${encodeURIComponent(pathname)}`
              : null
          }
          contactEmail={contactEmail}
          copy={copy}
        />
      )}
      {sent && <FeedbackSentToast copy={copy} onDone={() => setSent(false)} />}
    </>
  )
}

function SignedOutDialog({
  onClose,
  signInHref,
  contactEmail,
  copy,
}: {
  onClose: () => void
  signInHref: string | null
  contactEmail: string
  copy?: FeedbackCopy
}) {
  useEscapeKey(onClose)

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex overflow-y-auto bg-black/50 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-entry-title"
        className="m-auto w-full max-w-sm space-y-4 rounded-xl border bg-background p-5 text-foreground shadow-lg"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="feedback-entry-title" className="text-lg font-semibold">
            {copy?.title ?? 'Send feedback'}
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={copy?.close ?? 'Close'}
            title={copy?.close ?? 'Close'}
            onClick={onClose}
          >
            <X aria-hidden />
          </Button>
        </div>
        <div className="flex flex-col gap-2">
          {signInHref && (
            <Button asChild variant="brand">
              <a href={signInHref}>
                {copy?.signIn ?? 'Sign in to send feedback'}
              </a>
            </Button>
          )}
          <Button asChild variant="outline">
            <a href={`mailto:${contactEmail}`}>{copy?.emailUs ?? 'Email us'}</a>
          </Button>
        </div>
      </div>
    </div>,
    document.body
  )
}
