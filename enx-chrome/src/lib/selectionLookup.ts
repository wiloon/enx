import { countHanChars } from './articleLanguage'

// Where a text selection is not looked up (#664). Unlike click lookup,
// selection lookup ignores the tag exclusions (<a>, <code>, ...): selecting is
// how a word there gets looked up at all.

export const EDITABLE_REGION_SELECTOR =
  '[contenteditable]:not([contenteditable="false"])'

// Text fields. Chrome reports a selection inside one through
// getSelection().toString(), so without this a double-click in a search box
// was looked up and the popover took the field's selection away.
const TEXT_FIELD_SELECTOR = 'input, textarea'

// True when any of `nodes` sits in an editable region or a text field (on
// every adapter) or in one of the adapter's lookupExcludedSelectors.
export const isSelectionLookupExcluded = (
  nodes: readonly (Node | null)[],
  adapterExclusions: readonly string[] = []
): boolean => {
  const selector = [
    EDITABLE_REGION_SELECTOR,
    TEXT_FIELD_SELECTOR,
    ...adapterExclusions,
  ].join(', ')
  return nodes.some(node => {
    const element = node instanceof Element ? node : node?.parentElement
    return element?.closest(selector) != null
  })
}

export const MAX_SELECTION_CODE_POINTS = 1000
const SELECTION_DICTIONARY_MAX_WORDS = 5
const SENTENCE_END_PUNCTUATION = /[.?!]/

// The caller passes a non-empty, trimmed selection. Han characters make it
// sentence text even when the selection has no spaces or sentence punctuation.
export function selectionLookupKind(
  text: string
): 'too-long' | 'sentence' | 'phrase' | 'word' {
  if ([...text].length > MAX_SELECTION_CODE_POINTS) return 'too-long'

  const wordCount = text.split(/\s+/).length
  if (
    countHanChars(text) > 0 ||
    SENTENCE_END_PUNCTUATION.test(text) ||
    wordCount > SELECTION_DICTIONARY_MAX_WORDS
  ) {
    return 'sentence'
  }
  return wordCount === 1 ? 'word' : 'phrase'
}
