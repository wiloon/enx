// Matches enx-api/savedpage/savedpage.go MaxTitleLength (Unicode code points).
export const MAX_SAVED_LINK_TITLE_LENGTH = 200

export type SavedLinkTitleValidation =
  | { kind: 'valid'; title: string }
  | { kind: 'unchanged' }
  | { kind: 'invalid'; error: string }

export function countCodePoints(value: string): number {
  let count = 0
  for (const _ of value) {
    count++
  }
  return count
}

export function validateSavedLinkTitle(
  draft: string,
  currentTitle: string
): SavedLinkTitleValidation {
  const trimmed = draft.trim()
  if (trimmed.length === 0) {
    return { kind: 'invalid', error: 'Title cannot be empty.' }
  }
  if (trimmed === currentTitle) {
    return { kind: 'unchanged' }
  }
  if (countCodePoints(trimmed) > MAX_SAVED_LINK_TITLE_LENGTH) {
    return {
      kind: 'invalid',
      error: `Title must be ${MAX_SAVED_LINK_TITLE_LENGTH} characters or fewer.`,
    }
  }
  return { kind: 'valid', title: trimmed }
}
