// Fires once when a mounted extension page returns to focus or visibility,
// coalescing focus and visibilitychange delivered in separate browser tasks.
export const watchPageReturn = (onReturn: () => void) => {
  let lastSignal: 'focus' | 'visible' | undefined
  const reset = () => {
    lastSignal = undefined
  }
  const returned = (signal: 'focus' | 'visible') => {
    if (lastSignal && lastSignal !== signal) {
      lastSignal = undefined
      return
    }
    // Visibility in an unfocused window is independent of a later focus.
    lastSignal =
      signal === 'visible' && !document.hasFocus() ? undefined : signal
    onReturn()
  }
  const focus = () => returned('focus')
  const visibility = () =>
    document.visibilityState === 'visible' ? returned('visible') : reset()
  window.addEventListener('blur', reset)
  window.addEventListener('focus', focus)
  document.addEventListener('visibilitychange', visibility)
  return {
    reset,
    stop: () => {
      window.removeEventListener('blur', reset)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', visibility)
    },
  }
}
