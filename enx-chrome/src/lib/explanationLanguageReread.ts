// Re-reading the open popover's word after 中 / EN is chosen (ADR-129,
// ADR-138): same
// word, no count, keep LoadCount/Known, drop late answers for another language
// or a replaced popover, and run the miss / auth-failure handlers as a click
// would. The content script owns the overlay; this owns the decision flow.

import type { createStore } from 'jotai'
import { resetAiLookup } from '@/lib/aiLookupFlow'
import type { ExplanationLanguage } from '@/lib/assumedExplanationLanguage'
import {
  runDictionaryLookup,
  type DictionaryLookupDeps,
} from '@/lib/dictionaryLookup'
import {
  isSignedOutFailure,
  isUnverifiedFailure,
  showSessionUnverified,
  showSignedOut,
} from '@/lib/signedOut'
import {
  currentWordAtom,
  errorAtom,
  errorNeedsReloadAtom,
  isTranslatingAtom,
  lookupNoticeAtom,
} from '@/store/atoms'
import type { BackgroundResponse, WordData } from '@/types'

type Store = ReturnType<typeof createStore>

export type ExplanationLanguageRereadDeps = {
  store: Store
  // Page state carried across the re-read so the count badge and Known stay.
  state?: WordData
  get: DictionaryLookupDeps['get']
  record: (wordId: string) => Promise<BackgroundResponse>
  isActive: () => boolean
  isCurrent: () => boolean
  // Shows the new definition in the side panel, counting nothing.
  mirror: (word: WordData) => void
  onMiss: (word: WordData) => void
  // The re-read ended on the unverified notice: Retry must repeat it.
  onUnverified?: () => void
}

// Invalidates an in-flight initial lookup when 中 / EN switches, and keeps
// each switch's own answers from landing after a later switch.
export function createPopoverLookupGate() {
  let generation = 0
  return {
    beginInitial() {
      const g = generation
      return { isCurrent: () => generation === g }
    },
    beginSwitch(language: ExplanationLanguage) {
      generation += 1
      const g = generation
      return {
        language,
        isCurrent: () => generation === g,
      }
    },
  }
}

export async function rereadForExplanationLanguage(
  word: string,
  language: ExplanationLanguage,
  deps: ExplanationLanguageRereadDeps
): Promise<void> {
  const { store } = deps
  resetAiLookup(store)
  store.set(isTranslatingAtom, true)
  store.set(errorAtom, null)
  store.set(lookupNoticeAtom, null)

  let accepted = false
  const wordData = await runDictionaryLookup(
    word,
    // The chosen language is asked for as the request-level language, never
    // saved (ADR-129).
    { counts: false, state: deps.state, visitLanguage: language },
    {
      get: deps.get,
      record: deps.record,
      isActive: deps.isActive,
      isCurrent: deps.isCurrent,
      onDefinition: data => {
        if (
          data.ExplanationLanguage &&
          data.ExplanationLanguage !== language
        ) {
          if (deps.isCurrent()) store.set(isTranslatingAtom, false)
          return
        }
        accepted = true
        store.set(currentWordAtom, data)
        store.set(isTranslatingAtom, false)
      },
      onCounted: () => {},
      onRecordFailure: () => {},
      onFailure: response => {
        if (!deps.isCurrent()) return
        if (isSignedOutFailure(response)) {
          showSignedOut(store)
        } else if (isUnverifiedFailure(response)) {
          showSessionUnverified(store, 'lookup')
          deps.onUnverified?.()
        } else {
          store.set(
            errorAtom,
            response.error || 'Translation service unavailable'
          )
          store.set(
            errorNeedsReloadAtom,
            response.extensionUpdated === true
          )
          store.set(isTranslatingAtom, false)
        }
      },
    }
  )
  if (accepted && wordData && deps.isCurrent()) {
    deps.mirror(wordData)
    deps.onMiss(wordData)
  }
}
