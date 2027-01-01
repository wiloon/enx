// The word popover's callback rules (#1455): what each button and each late
// reply does to the popover, the word cache and the Side Panel. The content
// script owns the overlay, its React root and the DOM; it passes in messaging,
// the cache and the page operations, so these rules run on fakes.

import type { createStore } from 'jotai'
import { createAccountScope } from '@/lib/accountSession'
import {
  handleLookupMiss,
  resetAiLookup,
  runAiLookup,
  type AiLookupDeps,
} from '@/lib/aiLookupFlow'
import {
  runAnonymousClick,
  showAnonymousSentencePrompt,
} from '@/lib/anonymousLookup'
import type { ExplanationLanguage } from '@/lib/assumedExplanationLanguage'
import { runDictionaryLookup } from '@/lib/dictionaryLookup'
import {
  explanationLanguageField,
  type VisitLanguage,
} from '@/lib/explanationLanguage'
import {
  createPopoverLookupGate,
  rereadForExplanationLanguage,
} from '@/lib/explanationLanguageReread'
import {
  mayOpenAccountSidePanel,
  type LearningAccess,
} from '@/lib/learningAccess'
import { bindPopoverAiLookupGate } from '@/lib/popoverAiLookupGate'
import type { RecordLookup } from '@/lib/queryCount'
import {
  isSignedOutFailure,
  isUnverifiedFailure,
  showSessionUnverified,
  showSignedOut,
} from '@/lib/signedOut'
import type {
  BackgroundRequest,
  BackgroundResponseOf,
} from '@/lib/messageContract'
import type { PageSendFailure } from '@/lib/messaging'
import { LOOKUP_FAILED_MESSAGE } from '@/lib/extensionContext'
import { sentenceWordStates, wordKey } from '@/lib/wordHighlight'
import {
  anonymousMissLanguageAtom,
  anonymousNoticeAtom,
  currentWordAtom,
  errorAtom,
  errorNeedsReloadAtom,
  isTranslatingAtom,
  lookupNoticeAtom,
  sentencePanelHintAtom,
  sessionUnverifiedAtom,
  signedOutAtom,
} from '@/store/atoms'
import type { BackgroundResponse, SentenceSource, WordData } from '@/types'

type Store = ReturnType<typeof createStore>

export const SENTENCE_PANEL_HINT =
  'Saved. Click or right-click the Catglish toolbar icon to view the sentence translation.'

export type WordPopoverRequest = Extract<
  BackgroundRequest,
  {
    type:
      | 'getOneWord'
      | 'recordPageWordLookup'
      | 'markKnown'
      | 'openSentencePanel'
      | 'recordWordLookup'
      | 'getAnonymousEntry'
  }
>

export type WordPopoverSend = <Request extends WordPopoverRequest>(
  message: Request
) => Promise<BackgroundResponseOf<Request> | PageSendFailure>

export type WordPopoverEffects = {
  store: Store
  // The overlay controller's check for this popover.
  isCurrentOverlay: () => boolean
  // accountScope.capture(): true until the account changes.
  captureAccount: ReturnType<typeof createAccountScope>['capture']
  send: WordPopoverSend
  wordCache: Record<string, WordData>
  // Called right after wordCache changed: refresh the underlines.
  wordChanged: (word: string) => void
  recordLookup: RecordLookup
  access: () => LearningAccess
  // Know It: hide this popover.
  hidePopover: () => void
  // The sentence panel opened: close whichever overlay is open.
  closeOverlay: () => void
  sentenceContext: () => { sentence: string; range: Range | null } | null
  sentenceSource: (range: Range, sentence: string) => SentenceSource | undefined
  highlightSentence: (range: Range) => void
  // The welcome page reads this on enx-ui only.
  stampLookedUp: () => void
  // The page's visit language (ADR-129), shared by every popover of this
  // content script.
  visitLanguage: VisitLanguage
}

// The freshness checks of one popover, built once from the controller's
// check and the account captured when it opened.
export const createPopoverFreshness = (
  isCurrentOverlay: () => boolean,
  captureAccount: WordPopoverEffects['captureAccount']
) => {
  const account = captureAccount()
  const popover = () => isCurrentOverlay() && account()
  return {
    // Dictionary recording: the account alone.
    account,
    // Reply UI: this popover, this account.
    popover,
    // Language-dependent results: also the request's lookup gate.
    gated: (gate: { isCurrent: () => boolean }) => () =>
      popover() && gate.isCurrent(),
  }
}

export function createWordPopoverCallbacks(
  word: string,
  fx: WordPopoverEffects
) {
  const { store, wordCache } = fx
  const fresh = createPopoverFreshness(fx.isCurrentOverlay, fx.captureAccount)
  const lookupGate = createPopoverLookupGate()
  let activeGate = lookupGate.beginInitial()
  const initialGate = activeGate
  // The language of a re-read that ended unverified, for Retry.
  let unverifiedReread: ExplanationLanguage | null = null

  const getWord = (
    w: string,
    refresh?: boolean,
    explanationLanguage?: ExplanationLanguage
  ) =>
    fx.send({
      type: 'getOneWord',
      word: w,
      ...(refresh ? { refresh } : {}),
      ...(explanationLanguage ? { explanationLanguage } : {}),
    })
  const mirror = (data: WordData, reread = false) =>
    fx.send({
      type: 'recordPageWordLookup',
      word: word.trim().toLowerCase(),
      ecp: data,
      ...(reread ? { reread: true } : {}),
    })

  const baseAiDeps: AiLookupDeps = {
    store,
    isCurrent: fresh.popover,
    onDefined: defined => {
      wordCache[wordKey(word)] = defined
      fx.wordChanged(word)
      // A word the AI was confident enough to store is in the user's
      // vocabulary like any other lookup; mirror it into the side panel.
      void mirror(defined)
    },
    recordLookup: fx.recordLookup,
    visitLanguage: fx.visitLanguage.get,
  }
  const aiDepsFor = (gate: { isCurrent: () => boolean }) =>
    bindPopoverAiLookupGate(baseAiDeps, gate)

  const showLookupFailure = (response: BackgroundResponse) => {
    if (isSignedOutFailure(response)) {
      showSignedOut(store)
    } else if (isUnverifiedFailure(response)) {
      showSessionUnverified(store, 'lookup')
    } else {
      store.set(errorAtom, response.error || 'Translation service unavailable')
      store.set(errorNeedsReloadAtom, response.extensionUpdated === true)
      store.set(isTranslatingAtom, false)
    }
  }

  // ADR-053: the underline goes at once, here and in the Side Panel, which
  // hears the same markKnown message. A call that still fails is left as is.
  const markKnown = async (englishWord: string) => {
    const cached = wordCache[wordKey(englishWord)]
    const updated: WordData = cached
      ? { ...cached, Known: true }
      : {
          Key: englishWord,
          English: englishWord,
          Pronunciation: '',
          Chinese: '',
          LoadCount: 0,
          Known: true,
          WordType: 0,
        }
    wordCache[wordKey(englishWord)] = updated
    store.set(currentWordAtom, updated)
    fx.wordChanged(englishWord)
    fx.hidePopover()

    try {
      const response = await fx.send({ type: 'markKnown', word: englishWord })
      if (!response.success) {
        console.warn('Marking word as known failed:', response.error)
      }
    } catch (error) {
      console.error('Error marking word as known:', error)
    }
  }

  // Best-effort direct panel open (spec §3.2); ADR-085: the popover closes
  // only once the panel really opened, and a reply for another popover or
  // account touches nothing.
  const openSentencePanel = async () => {
    // ADR-095: anonymous mode never opens the Side Panel.
    if (!mayOpenAccountSidePanel(fx.access())) {
      showAnonymousSentencePrompt(store, true)
      return
    }
    store.set(sentencePanelHintAtom, null)

    const context = fx.sentenceContext()
    const sentence = context?.sentence || word
    const visitLanguage = fx.visitLanguage.get()
    // ADR-025: mark the sentence so it's findable after the side panel.
    if (context?.range) fx.highlightSentence(context.range)

    const source = context?.range && fx.sentenceSource(context.range, sentence)
    const showHint = () => store.set(sentencePanelHintAtom, SENTENCE_PANEL_HINT)
    try {
      const response = await fx.send({
        type: 'openSentencePanel',
        word,
        sentence,
        wordStates: sentenceWordStates(sentence, wordCache),
        ...(source ? { source } : {}),
        ...explanationLanguageField(visitLanguage),
      })
      if (!fresh.popover()) return
      if (response.success && response.panelOpened) fx.closeOverlay()
      else showHint()
    } catch (error) {
      console.error('Error opening sentence panel:', error)
      if (fresh.popover()) showHint()
    }
  }

  const aiLookup = () => {
    const current = store.get(currentWordAtom)
    void runAiLookup(
      current?.English || word,
      { auto: false },
      aiDepsFor(activeGate)
    )
  }

  // ADR-129 / ADR-138: 中 / EN re-reads this word in the chosen language with
  // no count and saves nothing; the choice is the page's visit language.
  const explanationLanguageChanged = (language: ExplanationLanguage) => {
    if (!fresh.popover() || !fx.visitLanguage.set(language)) return
    activeGate = lookupGate.beginSwitch(language)
    const switchGate = activeGate
    if (fx.access() === 'anonymous') return anonymousSwitch(language, switchGate)
    unverifiedReread = null
    // A newer switch dismisses the earlier attempt's Retry notice.
    store.set(sessionUnverifiedAtom, null)
    return rereadForExplanationLanguage(word.trim(), language, {
      store,
      state: store.get(currentWordAtom) ?? undefined,
      get: getWord,
      record: wordId => fx.send({ type: 'recordWordLookup', wordId }),
      isActive: fresh.account,
      isCurrent: fresh.gated(switchGate),
      mirror: data => void mirror(data, true),
      onMiss: data => handleLookupMiss(data, aiDepsFor(switchGate)),
      onUnverified: () => {
        unverifiedReread = language
      },
    })
  }

  // ADR-095 Decision 3: one request per click, nothing cached or counted.
  // The language is the page's chosen one, or none for the server to infer.
  const anonymousRequest = (
    language: ExplanationLanguage | undefined,
    gate: { isCurrent: () => boolean }
  ) =>
    runAnonymousClick(
      word,
      {
        store,
        get: (w, l) =>
          fx.send({
            type: 'getAnonymousEntry',
            word: w,
            ...(l ? { explanationLanguage: l } : {}),
          }),
        isCurrent: fresh.gated(gate),
        onFound: fx.stampLookedUp,
      },
      language
    )
  const anonymousClick = () =>
    anonymousRequest(fx.visitLanguage.get(), initialGate)

  // ADR-129 Decision 4: the switch re-requests the word once, uncached.
  const anonymousSwitch = (
    language: ExplanationLanguage,
    gate: { isCurrent: () => boolean }
  ) => {
    store.set(isTranslatingAtom, true)
    store.set(errorAtom, null)
    store.set(anonymousNoticeAtom, null)
    return anonymousRequest(language, gate)
  }

  const signedInClick = async () => {
    const popoverGate = fresh.gated(initialGate)
    const wordData = await runDictionaryLookup(
      word.trim(),
      { counts: true, visitLanguage: fx.visitLanguage.get() },
      {
        get: getWord,
        // Recording needs only the account: a request not yet sent is
        // suppressed once it changed.
        record: wordId =>
          fresh.account()
            ? fx.send({ type: 'recordWordLookup', wordId })
            : Promise.resolve({ success: false }),
        isActive: fresh.account,
        isCurrent: popoverGate,
        onDefinition: data => {
          store.set(currentWordAtom, data)
          store.set(isTranslatingAtom, false)
          fx.stampLookedUp()
        },
        // The count outlives a replaced popover, but not the account.
        onCounted: data => {
          if (!fresh.account()) return
          wordCache[wordKey(word)] = data
          fx.wordChanged(word)
          void mirror(data)
        },
        onRecordFailure: response => store.set(lookupNoticeAtom, response),
        onFailure: showLookupFailure,
      }
    )
    const aiDeps = aiDepsFor(initialGate)
    if (wordData && aiDeps.isCurrent()) handleLookupMiss(wordData, aiDeps)
  }

  const fetchTranslation = async () => {
    try {
      if (fx.access() === 'anonymous') await anonymousClick()
      else await signedInClick()
    } catch (error) {
      console.error('Error fetching word translation:', error)
      // send never rejects, so this is a bug in handling the answer, not a
      // network failure.
      store.set(errorAtom, LOOKUP_FAILED_MESSAGE)
      store.set(isTranslatingAtom, false)
    }
  }

  // Retry on the unverified notice (#686): the operation that produced the
  // notice is sent again as a fresh attempt.
  const retryUnverified = () => {
    const request = store.get(sessionUnverifiedAtom)
    store.set(lookupNoticeAtom, null)
    store.set(sessionUnverifiedAtom, null)
    if (request === 'ai-lookup') {
      aiLookup()
    } else if (unverifiedReread) {
      // A fresh switch gate, so the earlier attempt can no longer land.
      void explanationLanguageChanged(unverifiedReread)
    } else {
      store.set(isTranslatingAtom, true)
      void fetchTranslation()
    }
  }

  // The popover just rendered: show the loading state.
  const showLoading = () => {
    store.set(currentWordAtom, null)
    store.set(isTranslatingAtom, true)
    store.set(errorAtom, null)
    store.set(lookupNoticeAtom, null)
    store.set(errorNeedsReloadAtom, false)
    store.set(signedOutAtom, false)
    store.set(sessionUnverifiedAtom, null)
    store.set(anonymousNoticeAtom, null)
    store.set(anonymousMissLanguageAtom, null)
    store.set(sentencePanelHintAtom, null)
    resetAiLookup(store)
  }

  return {
    showLoading,
    lookUp: fetchTranslation,
    markKnown,
    openSentencePanel,
    aiLookup,
    retryUnverified,
    explanationLanguageChanged,
    // "Always explain in …" saves to the account: signed-in users only. The
    // 中 / EN switch itself is offered to everyone.
    offersSaveControl: fx.access() !== 'anonymous',
  }
}
