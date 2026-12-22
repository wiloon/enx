'use client'

const CHANNEL = 'enx:auth-change'
const HINT = 'auth-changed'

function openChannel() {
  try {
    return new window.BroadcastChannel(CHANNEL)
  } catch {
    return null
  }
}

export function publishAuthChange() {
  const channel = openChannel()
  try {
    channel?.postMessage(HINT)
  } catch {
    // Focus restoration remains available if publication fails.
  } finally {
    channel?.close()
  }
}

// The hint is deliberately empty of session data. Each adapter checks its
// own provider and focus restoration covers browsers without BroadcastChannel.
export function subscribeToAuthChange(refresh: () => void) {
  const channel = openChannel()
  const message = (event: MessageEvent) => {
    if (event.data === HINT) refresh()
  }
  const visible = () => {
    if (document.visibilityState === 'visible') refresh()
  }
  channel?.addEventListener('message', message)
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', visible)
  return () => {
    channel?.removeEventListener('message', message)
    channel?.close()
    window.removeEventListener('focus', refresh)
    document.removeEventListener('visibilitychange', visible)
  }
}
