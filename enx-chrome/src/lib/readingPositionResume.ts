// Coming back to a book (ADR-081 Decision 3, #897): when learning mode turns
// on, a book with a reading position gets a corner prompt. Clicking it finds
// the sentence in the article as it is now, scrolls there and highlights it (ADR-084); it
// never opens the side panel. The prompt goes once it is clicked, dismissed,
// or a new sentence on this page becomes the position. The DOM side is the
// view, passed in.

import { readArticleText } from '@/lib/articleText'
import { findReadingAnchor } from '@/lib/readingAnchor'
import type { ReadingAnchor } from '@/lib/readingPositions'

export const PREVIEW_CHARS = 80

export const NOT_FOUND_NOTICE =
  "Couldn't find your last sentence on this page. This is about where it was."
export const NOT_SAVED_NOTICES = {
  'storage-full':
    "Your reading position wasn't saved: Catglish's storage for reading positions is full.",
  'write-failed': "Your reading position wasn't saved.",
} as const

export type NotSavedCode = keyof typeof NOT_SAVED_NOTICES

export type ReadingPositionResumeMessage =
  | { type: 'openReadingPosition'; bookKey: string; owner: string }
  | { type: 'resumeReadingPosition'; offer: string }
  | { type: 'clearReadingPositionHandoff' }

export type ResumeOpenResult =
  | { ok: true; position: ReadingAnchor | null; offer?: string; chapter?: boolean; reveal?: true }
  | { ok: false; code: string }

/** A failure is red; a missing sentence is only a warning. */
export type NoticeTone = 'failure' | 'warning'

export interface ReadingPositionView {
  showPrompt(preview: string, actions: { jump(): void; dismiss(): void }, chapter?: string): void
  hidePrompt(): void
  showNotice(text: string, tone: NoticeTone): void
  /** Scrolls `range` into view; highlights it only when it is the sentence. */
  reveal(range: Range, highlight: boolean): void
}

export interface ReadingPositionResumeDeps {
  send: (message: ReadingPositionResumeMessage) => Promise<unknown>
  view: ReadingPositionView
}

/** The start of the sentence, as the prompt shows it. */
export const promptPreview = (sentence: string) =>
  sentence.length <= PREVIEW_CHARS
    ? sentence
    : `${sentence.slice(0, PREVIEW_CHARS).trimEnd()}…`

const chapterName = (address: string) => {
  const slug = new URL(address).pathname.split('/').filter(Boolean).at(-1) ?? ''
  const name = slug.replace(/-/g, ' ')
  return name.charAt(0).toUpperCase() + name.slice(1)
}

export function createReadingPositionResume(deps: ReadingPositionResumeDeps) {
  const { view } = deps
  // Bumped whenever the prompt must go, so an open still in flight shows
  // nothing afterwards.
  let generation = 0
  let notSavedShown = false

  const hide = () => {
    generation++
    view.hidePrompt()
  }

  const jump = (article: readonly Element[], position: ReadingAnchor) => {
    hide()
    const text = readArticleText(article)
    const found = findReadingAnchor(text.text, position)
    const end = found.found ? found.offset + position.sentence.length : 0
    const range = found.found
      ? text.rangeOf(found.offset, end)
      : text.rangeOf(
          Math.min(found.offset, text.text.length - 1),
          text.text.length
        )
    if (range) view.reveal(range, found.found)
    if (!found.found || !range) view.showNotice(NOT_FOUND_NOTICE, 'warning')
  }

  return {
    jump,
    /**
     * Learning mode turned on over `article`: opens the book's server position.
     * `prompt: false` still opens the book but suppresses the resume hint
     * (ADR-088 Decision 5: tomeshelf restores the position itself).
     */
    async open(
      bookKey: string | null,
      article: readonly Element[],
      opts: { owner: string; current(): boolean; prompt: boolean }
    ) {
      hide()
      if (!bookKey || article.length === 0) return
      const opened = generation
      const reply = (await deps.send({ type: 'openReadingPosition', bookKey, owner: opts.owner })) as
        ResumeOpenResult | null
      if (!reply?.ok || !reply.position || opened !== generation || !opts.current()) return
      const { position, offer, chapter, reveal } = reply
      if (reveal) return jump(article, position)
      if (!opts.prompt || !offer) return
      view.showPrompt(promptPreview(position.sentence), {
        jump: async () => {
          if (opened !== generation) return
          hide()
          if (!opts.current()) return
          const clicked = generation
          const checked = (await deps.send({ type: 'resumeReadingPosition', offer })) as
            { ok: boolean } | null
          if (!chapter && checked?.ok && clicked === generation && opts.current()) jump(article, position)
        },
        dismiss: hide,
      }, chapter ? chapterName(position.sourceUrl) : undefined)
    },

    /** A new sentence on this page is the position now. */
    recorded: hide,

    /** Learning mode is off on this page. */
    close: hide,

    /** A write failed; the user hears it once per page session. */
    notSaved(code: NotSavedCode) {
      if (notSavedShown) return
      notSavedShown = true
      view.showNotice(NOT_SAVED_NOTICES[code], 'failure')
    },
  }
}
