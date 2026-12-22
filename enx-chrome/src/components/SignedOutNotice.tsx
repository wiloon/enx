import { SIGNED_OUT_MESSAGE } from '@/lib/signedOut'

const ACTION_CLASS =
  'font-medium whitespace-nowrap underline-offset-2 hover:underline active:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 rounded-sm'

// The signed-out state (#236) in the word popup and a side-panel row: amber,
// with a Sign in that starts the ADR-020 web sign-in. The unverified state
// (#686) passes its own message and a Retry, shown before Sign in.
export default function SignedOutNotice({
  testId,
  onSignIn,
  onRetry,
  message = SIGNED_OUT_MESSAGE,
  className = '',
  variant = 'warning',
}: {
  testId: string
  onSignIn: () => void
  onRetry?: () => void
  message?: string
  className?: string
  variant?: 'warning' | 'invitation'
}) {
  const invitation = variant === 'invitation'
  const actionClass = `${ACTION_CLASS} ${invitation ? 'text-brand focus-visible:outline-brand' : 'focus-visible:outline-warning-foreground'}`
  return (
    <div
      data-testid={testId}
      className={`flex items-center justify-between gap-2 rounded-sm ${invitation ? 'flex-wrap bg-muted text-muted-foreground' : 'border border-warning bg-warning-muted text-warning-foreground'} ${className}`}
    >
      <span className="flex-1">{message}</span>
      {onRetry && (
        <button
          type="button"
          data-testid={`${testId}-retry`}
          onClick={onRetry}
          className={actionClass}
        >
          Retry
        </button>
      )}
      <button
        type="button"
        data-testid={`${testId}-sign-in`}
        onClick={onSignIn}
        className={actionClass}
      >
        Sign in
      </button>
    </div>
  )
}
