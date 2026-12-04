// Leaves the app for an external page, such as a Stripe session. A seam of its
// own because jsdom's window.location cannot be replaced in a test.
export function redirectTo(url: string): void {
  window.location.assign(url)
}

// A full page load of an in-app URL, keeping the history behaviour of the
// router call it replaces. Used across the boundary between /welcome (UI
// language by choice) and the English-only routes under the same root layout:
// a client-side navigation would keep the old document's <html lang> and
// messages.
export function navigateFully(
  url: string,
  mode: 'push' | 'replace' = 'push'
): void {
  if (mode === 'replace') window.location.replace(url)
  else window.location.assign(url)
}
