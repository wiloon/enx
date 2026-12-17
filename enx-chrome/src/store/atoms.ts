import { atom } from 'jotai'
import { WordData, type BackgroundResponse } from '@/types'
import { createUserAtom } from '@/lib/storageAtoms'
import type { ReadAnywayOffer } from '@/lib/readAnyway'

// Demo counter (keeping for hello world demo)
export const countAtom = atom(0)

// User profile mirror of the Clerk session (ADR-015), populated in the popup by
// <ClerkUserSync>. Consumers read user.isLoggedIn / user.username.
export const userAtom = createUserAtom()

// Current word being displayed in popup
export const explanationLanguageSwitchEnabledAtom = atom(true)

export const currentWordAtom = atom<WordData | null>(null)

// Loading states
export const isLoadingAtom = atom(false)
export const isTranslatingAtom = atom(false)

// The popup's sign-out is in flight. clerk-js clears the user before its
// server call returns, so useUser() reports isLoaded: false meanwhile; this
// tells the auth gate to say "Signing out…" instead of "Loading…".
export const signingOutAtom = atom(false)

// Error state
// A refused cache-hit POST is shown below the definition (ADR-061).
export const lookupNoticeAtom = atom<BackgroundResponse | null>(null)

export const errorAtom = atom<string | null>(null)

// The popup's Read anyway offer (#1866): the document a not-english error
// refused. Null for any other error.
export const readAnywayOfferAtom = atom<ReadAnywayOffer | null>(null)

// Bumped when a Read anyway run turns learning mode on outside the popup's
// own enable handler, so the card re-reads the tab's status.
export const learningModeRevisionAtom = atom(0)

// The word popup's error is "reload this page" (lib/extensionContext.ts), so
// it offers a Reload page button.
export const errorNeedsReloadAtom = atom(false)

// The word popup's session ended (#236): it shows the signed-out state with
// Sign in in place of a definition.
export const signedOutAtom = atom(false)

// An anonymous lookup's line with Sign in (ADR-095): under the definition,
// or in place of one. Null when the popup was not looked up anonymously.
export const anonymousNoticeAtom = atom<string | null>(null)

// The language an anonymous miss was answered in (ADR-129): with no
// definition on screen, it keeps that 中 / EN button pressed.
export const anonymousMissLanguageAtom = atom<'zh-Hans' | 'en' | null>(null)

// The word popup's lookup or AI lookup came back unverified (#686): it shows
// the unverified notice with Retry and Sign in, and Retry re-sends this
// request. Null when the popup is not in that state.
export type UnverifiedRequest = 'lookup' | 'ai-lookup'
export const sessionUnverifiedAtom = atom<UnverifiedRequest | null>(null)

// The AI word fallback inside the word popup (ADR-045): what a lookup that
// found nothing offers, and where an AI lookup stands.
export type AiLookupState =
  | { status: 'idle' }
  // Not found: a "Look up with AI" button. canUse false = the user can't use
  // AI yet, so the button points at billing instead.
  | { status: 'offer'; canUse: boolean }
  | { status: 'loading' }
  // The definition is in currentWordAtom.
  | { status: 'found' }
  | { status: 'none' }
  | {
      status: 'error'
      reason: 'credit' | 'rate-limited' | 'not-entitled' | 'unavailable'
      // Shown instead of the reason's stock text when the server said more.
      message?: string
    }

export const aiLookupAtom = atom<AiLookupState>({ status: 'idle' })

// The one-time "this word was sent to an AI provider" notice, shown with the
// first AI result. offerStop: also offer "Stop using AI automatically" (only
// when the lookup ran by itself).
export const aiNoticeAtom = atom<{ show: boolean; offerStop: boolean }>({
  show: false,
  offerStop: false,
})

// Shown in the word popup when "整句翻译" was clicked but chrome.sidePanel.open()
// could not be triggered directly (see TASK-SPEC-enx-chrome-sentence-translation-sidepanel.md
// §3.2 trigger path③) -- null hides the hint.
export const sentencePanelHintAtom = atom<string | null>(null)

// Extension enable state
export const extensionEnabledAtom = atom(false)

// Word cache for better performance
export const wordCacheAtom = atom<Record<string, WordData>>({})

// UI state for popup
export const popupVisibleAtom = atom(false)
export const popupPositionAtom = atom<{ x: number; y: number }>({ x: 0, y: 0 })

// Statistics
export const statsAtom = atom({
  wordsLearned: 0,
  totalQueries: 0,
  sessionTime: 0,
})
