// The popup's save card (ADR-032 Decision 4). It always shows the exact
// address that would be saved, so one click on Save is the whole
// confirmation; once saved, the same card offers Remove. The address sits on
// one line, cut with an ellipsis, and shows in full as the browser's native
// hover text (chosen over a custom tooltip after trying both). Save is a
// secondary outline action beside the disclosure. The copy says "link", not "page":
// enx-api keeps the address and title, never the page's content.

import { BookmarkIcon } from '@heroicons/react/24/outline'
import { BookmarkIcon as BookmarkSolidIcon } from '@heroicons/react/24/solid'

interface SaveLinkCardProps {
  /** The address as the browser has it; enx-api normalizes it on save. */
  url: string
  saved: boolean
  busy: 'saving' | 'removing' | null
  error?: string
  /** enx-ui's Saved page, where the whole list is managed. */
  savedListUrl: string
  onSave: () => void
  onRemove: () => void
}

export default function SaveLinkCard({
  url,
  saved,
  busy,
  error,
  savedListUrl,
  onSave,
  onRemove,
}: SaveLinkCardProps) {
  const address = (
    <span
      data-testid="save-link-url"
      title={url}
      className="mt-0.5 block cursor-default truncate font-sans text-[10.5px] leading-snug text-muted-foreground"
    >
      {url}
    </span>
  )
  const errorLine = error && (
    <p role="alert" className="mt-1.5 text-[11px] text-destructive">
      {error}
    </p>
  )

  return (
    <div
      role={saved ? 'status' : undefined}
      data-testid="save-link-card"
      className={`@container rounded-xl bg-background px-3 py-2 shadow-xs ring-1 ${saved ? 'ring-brand/40' : 'ring-border'}`}
    >
      <div
        className={`flex gap-[12px] @max-[18rem]:flex-wrap ${saved ? 'items-start' : 'items-center'}`}
      >
        <span
          className={`flex size-[32px] shrink-0 items-center justify-center rounded-lg ${saved ? 'bg-brand text-brand-foreground' : 'bg-brand-muted text-brand'}`}
        >
          {saved ? (
            <BookmarkSolidIcon className="h-[18px] w-[18px]" />
          ) : (
            <BookmarkIcon className="h-[18px] w-[18px]" />
          )}
        </span>
        <span className="min-w-0 flex-1 leading-tight @max-[18rem]:basis-1/2">
          <span className="block text-sm font-medium text-foreground">
            {saved ? 'Link saved' : 'Save this link'}
          </span>
          {!saved && (
            <span className="block text-[11px] text-muted-foreground">
              Link and title, not content
            </span>
          )}
          {address}
          {saved && (
            <a
              href={savedListUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="save-link-view-all"
              className="mt-1 inline-block text-[11px] font-medium text-brand hover:underline"
            >
              View all saved links ›
            </a>
          )}
        </span>
        {saved ? (
          <button
            type="button"
            data-testid="save-link-remove"
            onClick={onRemove}
            disabled={busy !== null}
            className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-60 @max-[18rem]:ml-auto"
          >
            {busy === 'removing' ? 'Removing…' : 'Remove'}
          </button>
        ) : (
          <button
            type="button"
            data-testid="save-link-save"
            onClick={onSave}
            disabled={busy !== null}
            className="flex shrink-0 items-center gap-1 rounded-lg border border-brand/40 px-2.5 py-1.5 text-xs font-medium text-brand transition hover:bg-brand-muted active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-60 @max-[18rem]:ml-auto"
          >
            <BookmarkSolidIcon className="h-3.5 w-3.5" />
            {busy === 'saving' ? 'Saving…' : 'Save'}
          </button>
        )}
      </div>
      {errorLine}
    </div>
  )
}
