'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { usePathname } from 'next/navigation'
import { Copy, X } from 'lucide-react'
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
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState(false)
  const close = () => setOpen(false)

  // The page has several triggers (help page end, footer). Claim the dialog
  // on activation and release it when the dialog closes or unmounts.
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
        ref={triggerRef}
        type="button"
        className="hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => {
          if (!isLoading && !dialogOpen) {
            dialogOpen = true
            setOpen(true)
          }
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
          triggerRef={triggerRef}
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
  triggerRef,
  onClose,
  signInHref,
  contactEmail,
  copy,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
  signInHref: string | null
  contactEmail: string
  copy?: FeedbackCopy
}) {
  useEscapeKey(onClose)
  const dialogRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const dialog = dialogRef.current!
    const trigger = triggerRef.current
    const closeButton = dialog.querySelector('button')!
    closeButton.focus()
    const containFocus = (event: FocusEvent) => {
      if (!dialog.contains(event.target as Node)) closeButton.focus()
    }
    document.addEventListener('focusin', containFocus)
    return () => {
      document.removeEventListener('focusin', containFocus)
      trigger?.focus()
    }
  }, [triggerRef])
  const [copyStatus, setCopyStatus] = useState<
    'idle' | 'pending' | 'copied' | 'failed'
  >('idle')
  useEffect(() => {
    if (copyStatus !== 'copied') return
    const timer = setTimeout(() => setCopyStatus('idle'), 2000)
    return () => clearTimeout(timer)
  }, [copyStatus])

  const copiedLabel = copy?.copied ?? 'Copied'

  async function copyEmail() {
    if (copyStatus === 'pending') return
    setCopyStatus('pending')
    try {
      await navigator.clipboard.writeText(contactEmail)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex overflow-y-auto bg-black/50 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return
          const controls =
            event.currentTarget.querySelectorAll<HTMLElement>('button, a[href]')
          const first = controls[0]
          const last = controls[controls.length - 1]
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first.focus()
          }
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-entry-title"
        className="m-auto w-full max-w-sm space-y-3 rounded-xl border bg-background p-5 text-foreground shadow-lg"
      >
        <div className="flex items-center justify-between gap-3">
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
            <Button
              asChild
              variant="brand"
              className="h-auto min-h-9 whitespace-normal text-center"
            >
              <a href={signInHref}>
                {copy?.signIn ?? 'Sign in to send feedback'}
              </a>
            </Button>
          )}
          <div
            className={signInHref ? 'border-t border-border pt-3' : undefined}
          >
            <p className="text-sm text-muted-foreground">
              {copy?.emailUs ?? 'Or contact us by email'}
            </p>
            <div className="grid grid-cols-[minmax(0,max-content)_max-content_max-content] items-center gap-x-1.5 text-xs">
              <a
                href={`mailto:${contactEmail}`}
                className="min-w-0 select-text break-all text-sm text-brand hover:underline active:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
              >
                {contactEmail}
              </a>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-brand hover:bg-brand/10 hover:text-brand aria-disabled:opacity-50 dark:hover:bg-brand/10"
                aria-label={copy?.copyEmail ?? 'Copy support email'}
                title={copy?.copyEmail ?? 'Copy support email'}
                aria-disabled={copyStatus === 'pending'}
                onClick={copyEmail}
              >
                <Copy aria-hidden />
              </Button>
              {/* Reserve the localized confirmation width in every state. */}
              <span aria-hidden className="invisible col-start-3 row-start-1">
                {copiedLabel}
              </span>
              <p
                role="status"
                className={`text-muted-foreground ${
                  copyStatus === 'failed'
                    ? 'col-span-3 row-start-2 text-sm'
                    : 'col-start-3 row-start-1'
                }`}
              >
                {copyStatus === 'failed'
                  ? (copy?.copyFailed ??
                    'Select the email address and copy it manually.')
                  : copyStatus === 'copied'
                    ? copiedLabel
                    : ''}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
