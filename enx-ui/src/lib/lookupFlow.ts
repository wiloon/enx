// One visit to /lookup: form submissions, the explanation-language switch
// (ADR-103 Decision 1) and Clear. A submission records at most one lookup,
// whatever is read for it afterwards, and a response that arrives after a newer
// read or a Clear is dropped.

import type {
  ApiResponse,
  ExplanationLanguage,
  WordLookupRecord,
} from '@/types'
import { lookupAnswer, type LookupAnswer } from './lookupAnswer'
import { recordLookup } from './queryCount'

const READ_FAILED = 'Failed to look up the word'

export interface LookupView {
  // The submitted word, whatever the input holds now.
  word: string
  // A form submission or a switch is reading definitions.
  reading?: 'search' | 'switch'
  recording: boolean
  clearing: boolean
  switchShown: boolean
  // The switch's selection; none when the last response named no language.
  language?: ExplanationLanguage
  answer?: LookupAnswer
  // A read that failed without an entry.
  error?: { error: string; code?: string; upgrade?: true }
}

export const initialLookupView: LookupView = {
  word: '',
  recording: false,
  clearing: false,
  switchShown: false,
}

export const canSwitch = (view: LookupView): boolean =>
  view.switchShown && !view.reading && !view.recording && !view.clearing

export interface LookupFlowDeps {
  read: (
    word: string,
    language?: ExplanationLanguage
  ) => Promise<ApiResponse<unknown>>
  record: (wordId: string) => Promise<ApiResponse<WordLookupRecord>>
  remove: (word: string) => Promise<unknown>
  // A recording request settled, so counts elsewhere may have changed.
  recorded: () => void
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
  // Replaced by each submission and by Clear; work holding an older one is
  // stale.
  let submission: Submission | undefined
  // The language chosen with the switch, for the rest of the visit.
  let chosen: ExplanationLanguage | undefined

  const update = (patch: Partial<LookupView>) => {
    view = { ...view, ...patch }
    show(view)
  }

  async function read(current: Submission, reading: 'search' | 'switch') {
    update({
      word: current.word,
      reading,
      recording: false,
      language: chosen ?? view.language,
      answer: undefined,
      error: undefined,
    })
    const fail = (error: NonNullable<LookupView['error']>) =>
      update({
        word: current.word,
        reading: undefined,
        switchShown: reading === 'switch',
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
      switchShown: true,
      language:
        answer.kind === 'result'
          ? answer.word.ExplanationLanguage
          : answer.language,
      answer: withRecording(answer, current.recording),
    })
    if (!record) return

    const recording = await recordLookup(wordId, deps.record)
    deps.recorded()
    if (current !== submission) return
    current.recording = recording
    update({ recording: false, answer: withRecording(answer, recording) })
  }

  return {
    async submit(input: string) {
      // A pending switch read does not hold the form back: the newer search
      // replaces it.
      if (view.reading === 'search') return
      const word = input.trim().toLowerCase()
      if (!word) return
      submission = { word, recordingSent: false, recording: {} }
      await read(submission, 'search')
    },

    async switchTo(language: ExplanationLanguage) {
      if (!submission || !canSwitch(view) || language === view.language) return
      chosen = language
      await read(submission, 'switch')
    },

    // Resolves to false when it left the view alone: there was no word to clear,
    // or a newer search was submitted meanwhile.
    async clear(): Promise<boolean> {
      if (!view.word) return false
      const cleared = submission && { ...submission }
      submission = cleared
      update({ reading: undefined, recording: false, clearing: true })
      try {
        await deps.remove(view.word)
        if (submission !== cleared) return false
        update({
          word: '',
          switchShown: false,
          language: undefined,
          answer: undefined,
          error: undefined,
        })
        return true
      } finally {
        update({ clearing: false })
      }
    },
  }
}
