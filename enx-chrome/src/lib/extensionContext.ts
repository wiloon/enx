// A content script outlives its extension: when Catglish is reloaded or
// updated, Chrome leaves the old script running in every open tab -- the
// underlines and click handlers still work -- but cuts its channel to the new
// service worker. Every chrome.runtime call from it then throws "Extension
// context invalidated". Nothing on the network is wrong, and only reloading
// the page injects a script that can talk to the extension again.
export const EXTENSION_UPDATED_MESSAGE =
  'Catglish was updated. Reload this page to keep looking up words.'

// For a lookup that failed in the content script itself, after the message
// went out (a bug, not the network: network failures come back from the
// background as NETWORK_ERROR_MESSAGE).
export const LOOKUP_FAILED_MESSAGE = 'Something went wrong. Please try again.'

export const isExtensionContextInvalidated = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.includes('Extension context invalidated')
}
