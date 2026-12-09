// The value of a form field that holds a positive whole number (digits only,
// above zero), or null for anything else. Each form keeps its own upper limit
// and error copy.
export function parsePositiveWholeNumber(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  return n > 0 ? n : null
}
