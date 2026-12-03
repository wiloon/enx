import { MousePointerClick } from 'lucide-react'

/** A picture of the popup button, not an interactive control. */
export function ReadWithCatglishChip() {
  return (
    // The label is the extension popup's own English button text, so it stays
    // English on the Chinese page: it identifies the control to press.
    <span
      lang="en"
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-brand px-2 py-1 align-middle text-xs font-semibold text-brand-foreground"
    >
      <MousePointerClick aria-hidden="true" className="size-4" />
      Read with Catglish
    </span>
  )
}
