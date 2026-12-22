import { useRef, useState, type ReactNode } from 'react'
import { useAtomValue } from 'jotai'
import {
  LockClosedIcon,
  SparklesIcon,
  XMarkIcon,
} from '@heroicons/react/20/solid'
import { billingUrl, stopAutomaticAiLookup } from '@/lib/aiLookup'
import { sendToBackground } from '@/lib/messaging'
import { fetchPreferences } from '@/lib/serverPreferences'
import { aiLookupAtom, aiNoticeAtom } from '@/store/atoms'

// The AI word fallback's pieces of the word popup (ADR-045): what a lookup that
// found nothing offers, the badge on a definition a model wrote, and the
// one-time notice that the word was sent to an AI provider.

const linkClass = 'text-brand hover:underline font-medium'
const buttonClass =
  'inline-flex items-center gap-1 text-sm text-brand hover:text-brand/80 font-medium'

export function AiMissPanel({
  onLookup,
  english = false,
}: {
  onLookup: () => void
  // en mode: idle and offer miss lines say "No English definition found."
  english?: boolean
}) {
  const state = useAtomValue(aiLookupAtom)
  const missLine = english
    ? 'No English definition found.'
    : 'Not found in the dictionary.'

  const lookupButton = (
    <button
      type="button"
      data-testid="word-popover-ai-lookup"
      onClick={onLookup}
      className={buttonClass}
    >
      <SparklesIcon className="h-4 w-4" aria-hidden="true" />
      Look up with AI
    </button>
  )

  switch (state.status) {
    case 'loading':
      return (
        <p
          data-testid="word-popover-ai-loading"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground"
          role="status"
        >
          {/* Pulses rather than spins: a rotating box pokes out of the
              card's scrolling body and flashes a scrollbar. */}
          <SparklesIcon
            className="h-4 w-4 shrink-0 text-brand animate-pulse"
            aria-hidden="true"
          />
          Not in the dictionary. Asking AI…
        </p>
      )

    case 'none':
      return (
        <p
          data-testid="word-popover-ai-none"
          className="text-sm text-muted-foreground"
        >
          AI couldn&apos;t define this word.
        </p>
      )

    case 'offer':
      return (
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">{missLine}</p>
          {state.canUse ? (
            lookupButton
          ) : (
            // Not available to this user yet: the button leads to billing, in a
            // new tab so the page being read stays put. It says so up front.
            <>
              <a
                data-testid="word-popover-ai-upgrade"
                href={billingUrl('lookup-miss')}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClass}
              >
                <LockClosedIcon className="h-4 w-4" aria-hidden="true" />
                Look up with AI
              </a>
              <p className="text-xs text-muted-foreground">
                Subscribe or add credit to use AI lookup.
              </p>
            </>
          )}
        </div>
      )

    case 'error':
      return (
        <div data-testid="word-popover-ai-error" className="space-y-1">
          <p className="text-sm text-destructive">
            {state.message || errorMessage(state.reason)}
          </p>
          {(state.reason === 'credit' || state.reason === 'not-entitled') && (
            <a
              href={billingUrl('ai-credit')}
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              Subscribe / add credit
            </a>
          )}
          {(state.reason === 'rate-limited' ||
            state.reason === 'unavailable') &&
            lookupButton}
        </div>
      )

    default:
      return (
        <p
          data-testid={
            english ? 'word-popover-en-miss' : 'word-popover-not-found'
          }
          className="text-sm text-muted-foreground"
        >
          {english
            ? 'No English definition found.'
            : 'Not found in the dictionary.'}
        </p>
      )
  }
}

function errorMessage(
  reason: 'credit' | 'rate-limited' | 'not-entitled' | 'unavailable'
): string {
  switch (reason) {
    case 'credit':
      return 'Not enough credit for an AI lookup.'
    case 'rate-limited':
      return 'Too many AI lookups. Try again in a moment.'
    case 'not-entitled':
      return 'AI lookup is available with a subscription or a credit balance.'
    default:
      return "AI lookup isn't available right now."
  }
}

type AutoState = 'loading' | 'on' | 'off' | 'unknown'
type StopState = 'idle' | 'saving' | 'stopped' | 'failed'

export function useAutomaticAiStop() {
  const [state, setState] = useState<StopState>('idle')
  const current = useRef<StopState>('idle')
  const stop = async () => {
    if (current.current === 'saving' || current.current === 'stopped') return
    current.current = 'saving'
    setState('saving')
    current.current = (await stopAutomaticAiLookup()) ? 'stopped' : 'failed'
    setState(current.current)
  }
  return { state, stop, current }
}

type AutomaticAiStop = ReturnType<typeof useAutomaticAiStop>

const automaticAiStoppedMessage =
  'Automatic AI lookup is off. You can turn it back on in the extension options or on the Catglish website.'

function StopAction({
  action,
  testId,
}: {
  action: AutomaticAiStop
  testId: string
}) {
  const { state, stop } = action
  return (
    <div aria-live="polite">
      {state === 'stopped' ? (
        <p>{automaticAiStoppedMessage}</p>
      ) : (
        <>
          {state === 'failed' && (
            <p className="text-destructive">
              Couldn&apos;t save your setting. Try again.
            </p>
          )}
          <button
            type="button"
            data-testid={testId}
            disabled={state === 'saving'}
            onClick={stop}
            className="inline-flex items-center gap-1 font-medium text-brand hover:underline active:text-brand/70 focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-60 disabled:no-underline"
          >
            {state === 'saving' ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent"
                />
                Saving…
              </>
            ) : (
              'Stop using AI automatically'
            )}
          </button>
        </>
      )}
    </div>
  )
}

// Marks a definition a model wrote, so the user knows it did not come from the
// dictionary. It is also the permanent way to switch automatic AI lookup off,
// so that is one click from the result and nobody has to find a settings page.
export function AiDefinition({
  children,
  action,
}: {
  children: ReactNode
  action: AutomaticAiStop
}) {
  const [open, setOpen] = useState(false)
  const [auto, setAuto] = useState<AutoState>('loading')
  const badgeRef = useRef<HTMLButtonElement>(null)
  const readVersion = useRef(0)

  // The popup doesn't know the user's setting for a cached definition, so it
  // asks the server when the badge is opened.
  const toggle = async () => {
    const opening = !open
    setOpen(opening)
    const version = ++readVersion.current
    if (!opening || action.current.current !== 'idle') return
    setAuto('loading')
    const isCurrent = () =>
      version === readVersion.current && action.current.current === 'idle'
    const result = await fetchPreferences(isCurrent)
    if (!isCurrent()) return
    setAuto(
      !result.ok
        ? 'unknown'
        : result.data.aiWordFallback.effective
          ? 'on'
          : 'off'
    )
  }

  const close = () => {
    ++readVersion.current
    setOpen(false)
    badgeRef.current?.focus()
  }

  const badge = (
    <button
      type="button"
      ref={badgeRef}
      data-testid="word-popover-ai-badge"
      onClick={toggle}
      aria-expanded={open}
      className="inline-flex items-center rounded-sm border border-border px-1 text-[10px] font-semibold leading-4 text-muted-foreground align-middle hover:bg-muted active:bg-muted focus-visible:outline-2 focus-visible:outline-brand"
      title="Defined by AI. Click for options."
    >
      AI
    </button>
  )

  return (
    <>
      {/* div, not p: an English sense list is a ul and must not sit in a p. */}
      <div className="text-sm leading-relaxed text-foreground">
        {children} {badge}
      </div>
      {open && (
        <div
          data-testid="word-popover-ai-menu"
          className="mt-1 space-y-1 rounded-sm border border-border bg-background p-2 text-xs text-muted-foreground"
        >
          <div className="flex items-start gap-1">
            <p className="flex-1">
              This definition was written by AI, not the dictionary.
            </p>
            <button
              type="button"
              aria-label="Close AI explanation"
              title="Close AI explanation"
              onClick={close}
              className="shrink-0 rounded-sm p-0.5 hover:bg-muted active:bg-muted focus-visible:outline-2 focus-visible:outline-brand"
            >
              <XMarkIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <a
            href={`chrome-extension://${chrome.runtime.id}/options.html`}
            onClick={event => {
              event.preventDefault()
              void sendToBackground({ type: 'openOptionsPage' })
            }}
            className="block text-brand hover:underline active:text-brand/70 focus-visible:outline-2 focus-visible:outline-brand"
          >
            Extension options
          </a>
          {action.state !== 'idle' || auto === 'on' ? (
            <StopAction action={action} testId="word-popover-ai-stop" />
          ) : auto === 'loading' ? (
            <p>Checking your AI setting…</p>
          ) : auto === 'off' ? (
            <p>Automatic AI lookup is off.</p>
          ) : (
            <p>Couldn&apos;t reach your AI setting. Try again in a moment.</p>
          )}
        </div>
      )}
    </>
  )
}

// Shown once per account, with the first AI result: the word was sent to an AI
// provider. When the lookup ran by itself it also offers to stop that.
export function AiNotice({ action }: { action: AutomaticAiStop }) {
  const { show, offerStop } = useAtomValue(aiNoticeAtom)
  if (!show) return null

  return (
    <div
      data-testid="word-popover-ai-notice"
      className="rounded-sm border border-brand/25 bg-brand-muted p-2 text-xs text-brand"
    >
      <p>
        Looked up with AI. Only this word was sent to an AI provider, never the
        sentence or the page. You&apos;ll only see this note once. To stop
        automatic AI lookup later, click the <strong>AI</strong> tag. To turn it
        on or off, open the extension options.
      </p>
      {offerStop && (
        <div className="mt-1">
          <StopAction action={action} testId="word-popover-ai-notice-stop" />
        </div>
      )}
    </div>
  )
}
