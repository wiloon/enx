import { FEEDBACK_TOAST_MS, type FeedbackOutcome } from '@/lib/feedback'
import { useEffect, useRef, useState } from 'react'

// What the two feedback forms (the popup's "Send feedback" and the popover's
// definition report) share: the "feedback sent" toast that goes away by
// itself, and a send that cannot run twice at once, with its pending and
// error state. Each form keeps its own payload and layout.

/** A toast flag that expires after FEEDBACK_TOAST_MS, with optional renewal. */
export function useFeedbackToast({ restartOnShow = false } = {}): [
  boolean,
  () => void,
] {
  const [showCount, setShowCount] = useState(0)
  useEffect(() => {
    if (!showCount) return
    const timer = setTimeout(() => setShowCount(0), FEEDBACK_TOAST_MS)
    return () => clearTimeout(timer)
  }, [showCount])
  return [
    showCount > 0,
    () => setShowCount(count => (restartOnShow ? count + 1 : 1)),
  ]
}

/**
 * Runs one send at a time. `run` resolves true when the feedback was sent;
 * a refusal puts its message in `error`. A second call while one is in
 * flight does nothing and resolves false.
 */
export function useFeedbackSend() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  // State lags a click; the ref stops a second one in the same tick.
  const inFlight = useRef(false)

  const run = async (send: () => Promise<FeedbackOutcome>) => {
    if (inFlight.current) return false
    inFlight.current = true
    setPending(true)
    setError(undefined)
    try {
      const outcome = await send()
      if (!outcome.sent) setError(outcome.message)
      return outcome.sent
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }

  return { pending, error, run }
}
