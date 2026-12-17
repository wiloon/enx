// One visit to /lookup: form submissions, the explanation-language switch
// (ADR-103 Decision 1). A submission records at most one lookup, whatever is
// read for it afterwards, and a response that arrives after a newer submission
// is dropped.

import type {
  ApiResponse,
  ExplanationLanguage,
  WordLookupRecord,
} from '@/types'
import type { PreferencesData } from '@/types/preferences'
import {
  aiWordOutcome,
  lookupAnswer,
  type AiOutcome,
  type LookupAnswer,
} from './lookupAnswer'
import { recordLookup } from './queryCount'

const READ_FAILED = 'Failed to look up the word'

export interface LookupView {
  // The submitted word, whatever the input holds now.
  word: string
  // A form submission or a switch is reading definitions.
  reading?: 'search' | 'switch'
  recording: boolean
  switchEligible: boolean
  // Present after a successful visit read that allows temporary switching.
  languageControls?: { savedLanguage?: string }
  // The switch's selection; none when the last response named no language.
  language?: ExplanationLanguage
  answer?: LookupAnswer
  // The AI word request for a miss: pending, then its outcome. Reset by every
  // read, so a new word or language starts clean.
  ai?: { kind: 'pending' } | AiOutcome
  // The one-time "only this word is sent" notice, shown with the first found
  // AI result. Reset by every read.
  aiNotice?: true
  // A read that failed without an entry.
  error?: { error: string; code?: string; upgrade?: true }
}

export const initialLookupView: LookupView = {
  word: '',
  recording: false,
  switchEligible: false,
}

export const showLanguageControls = (view: LookupView): boolean =>
  view.switchEligible && view.languageControls !== undefined

export const canSwitch = (view: LookupView): boolean =>
  showLanguageControls(view) && !view.reading && !view.recording

export interface LookupFlowDeps {
  read: (
    word: string,
    language?: ExplanationLanguage
  ) => Promise<ApiResponse<unknown>>
  readPreferences: () => Promise<ApiResponse<PreferencesData>>
  record: (wordId: string) => Promise<ApiResponse<WordLookupRecord>>
  // A recording request settled, so counts elsewhere may have changed.
  recorded: () => void
  // POST /api/dictionary/ai-word; the language is the one the page shows.
  aiWord: (
    word: string,
    language?: ExplanationLanguage
  ) => Promise<ApiResponse<unknown>>
  // Whether the one-time AI notice has not been seen yet; never rejects.
  aiNoticeDue: () => Promise<boolean>
  // Records that the notice was shown; never rejects.
  ackAiNotice: () => Promise<void>
}

interface Submission {
  word: string
  recordingSent: boolean
  recording: Awaited<ReturnType<typeof recordLookup>>
}

// The recording response stays with the submission: a definition in any
// language shows its count, known state or refusal.
const withRecording = (
  answer: LookupAnswer,
  { message, code, upgrade, ...state }: Submission['recording']
): LookupAnswer =>
  answer.kind === 'result'
    ? {
        ...answer,
        word: { ...answer.word, ...state },
        message,
        code,
        upgrade,
      }
    : answer

export function createLookupFlow(
  deps: LookupFlowDeps,
  show: (view: LookupView) => void
) {
  let view = initialLookupView
  // Replaced by each submission; work holding an older one is stale.
  let submission: Submission | undefined
  // The language chosen with the switch, for the rest of the visit.
  let chosen: ExplanationLanguage | undefined

  const update = (patch: Partial<LookupView>) => {
    view = { ...view, ...patch }
    show(view)
  }

  let preferencesRequested = false
  async function readLanguageControls() {
    if (preferencesRequested) return
    preferencesRequested = true
    try {
      const { success, data } = await deps.readPreferences()
      if (
        success &&
        data &&
        data.explanationLanguageSwitch?.effective !== false
      ) {
        update({
          languageControls: {
            savedLanguage: data.explanationLanguage?.effective,
          },
        })
      }
    } catch {
      // Keep using the saved language for this visit if the read fails.
    }
  }

  // Counts reads; an AI answer for an older read is dropped.
  let readCount = 0

  // Once the preference reads as set or the notice was shown, this visit asks
  // no more.
  let noticeSeen = false

  // Runs after the found result is shown and is not awaited, so neither the
  // read nor the write delays the recording.
  async function showAiNotice(at: number) {
    if (noticeSeen) return
    let due = true
    try {
      due = await deps.aiNoticeDue()
    } catch {
      // A read that fails counts as not seen.
    }
    if (!due) {
      noticeSeen = true
      return
    }
    if (at !== readCount) return
    noticeSeen = true
    update({ aiNotice: true })
    try {
      await deps.ackAiNotice()
    } catch {
      // The notice stays shown; the write is not retried.
    }
  }

  async function read(current: Submission, reading: 'search' | 'switch') {
    readCount++
    update({
      word: current.word,
      reading,
      recording: false,
      language: chosen ?? view.language,
      answer: undefined,
      ai: undefined,
      aiNotice: undefined,
      error: undefined,
    })
    const fail = (error: NonNullable<LookupView['error']>) =>
      update({
        word: current.word,
        reading: undefined,
        switchEligible: reading === 'switch',
        language: undefined,
        error,
      })

    let response: ApiResponse<unknown>
    try {
      response = await (chosen
        ? deps.read(current.word, chosen)
        : deps.read(current.word))
    } catch {
      if (current === submission) fail({ error: READ_FAILED })
      return
    }
    if (current !== submission) return
    if (!response.success) {
      fail({
        error: response.error || READ_FAILED,
        code: response.code,
        upgrade: response.upgrade,
      })
      return
    }

    const answer = lookupAnswer(current.word, response.data)
    const wordId = answer.kind === 'result' ? answer.word.Id : ''
    const record = wordId !== '' && !current.recordingSent
    if (record) current.recordingSent = true
    update({
      word: current.word,
      reading: undefined,
      recording: record,
      switchEligible: true,
      language:
        answer.kind === 'result'
          ? answer.word.ExplanationLanguage
          : answer.language,
      answer: withRecording(answer, current.recording),
    })
    void readLanguageControls()
    if (!record) return

    const recording = await recordLookup(wordId, deps.record)
    deps.recorded()
    if (current !== submission) return
    current.recording = recording
    update({ recording: false, answer: withRecording(answer, recording) })
  }

  return {
    savedLanguageChanged(savedLanguage: string | undefined) {
      if (view.languageControls) update({ languageControls: { savedLanguage } })
    },

    async submit(input: string) {
      // A pending switch read does not hold the form back: the newer search
      // replaces it.
      if (view.reading === 'search') return
      const word = input.trim().toLowerCase()
      if (!word) return
      submission = { word, recordingSent: false, recording: {} }
      await read(submission, 'search')
    },

    // Asks the AI to define the missed word, in the language the page shows.
    // Only a miss whose fallback can be used sends it, and only once at a time.
    async lookUpWithAi() {
      const { answer } = view
      if (
        !submission ||
        view.reading ||
        answer?.kind !== 'miss' ||
        !answer.aiFallback?.canUse ||
        (view.ai && view.ai.kind !== 'unavailable')
      )
        return
      const at = readCount
      const word = submission.word
      const language = view.languageControls ? view.language : undefined
      update({ ai: { kind: 'pending' } })
      let response: ApiResponse<unknown>
      try {
        response = await (language
          ? deps.aiWord(word, language)
          : deps.aiWord(word))
      } catch {
        response = { success: false }
      }
      if (at !== readCount) return
      const outcome = aiWordOutcome(word, response)
      update({ ai: outcome })
      if (outcome.kind === 'found') void showAiNotice(at)
      // A stored AI word joins the vocabulary when the lookup is recorded,
      // as for any hit (ADR-079).
      if (outcome.kind !== 'found' || !outcome.word.Id) return
      // Once per submission, like a hit: an earlier recording is reused.
      const current = submission
      if (!current.recordingSent) {
        current.recordingSent = true
        const recording = await recordLookup(outcome.word.Id, deps.record)
        deps.recorded()
        if (current !== submission) return
        current.recording = recording
      }
      if (at !== readCount) return
      const counted = withRecording(
        { kind: 'result', word: outcome.word },
        current.recording
      )
      if (counted.kind === 'result') {
        const { word, message, code, upgrade } = counted
        update({ ai: { kind: 'found', word, message, code, upgrade } })
      }
    },

    async switchTo(language: ExplanationLanguage) {
      if (!submission || !canSwitch(view) || language === view.language) return
      chosen = language
      await read(submission, 'switch')
    },
  }
}
