import type { ResolvedPronunciationRecording } from '@/lib/pronunciationRecording'

interface CreditLinkItem {
  label: string
  href: string
}

function collectExtraLinks(
  recording: ResolvedPronunciationRecording
): CreditLinkItem[] {
  const seen = new Set<string>([recording.sourceUrl, recording.licenseUrl])
  const items: CreditLinkItem[] = []
  const add = (label: string, href?: string) => {
    if (!href || seen.has(href)) return
    seen.add(href)
    items.push({ label, href })
  }

  add('Author', recording.authorUrl)
  for (const href of recording.credit.display.links ?? []) {
    add('Credit', href)
  }
  for (const href of recording.credit.creator.links ?? []) {
    add('Creator', href)
  }
  for (const href of recording.credit.source.links ?? []) {
    add('Source details', href)
  }
  for (const [key, notice] of Object.entries(recording.credit.notices ?? {})) {
    for (const href of notice.links ?? []) {
      add(key, href)
    }
  }
  return items
}

export default function PronunciationCredit({
  id,
  recording,
}: {
  id: string
  recording: ResolvedPronunciationRecording
}) {
  const displayText =
    recording.credit.display.text.trim() || recording.author.trim()
  const creatorText = recording.credit.creator.text.trim()
  const sourceText = recording.credit.source.text.trim()
  const notices = Object.entries(recording.credit.notices ?? {})
  const extraLinks = collectExtraLinks(recording)
  const sourceLabel =
    recording.source === 'wikimedia-commons'
      ? 'Wikimedia Commons'
      : recording.source

  return (
    <div
      id={id}
      data-testid="pronunciation-attribution"
      role="region"
      aria-label="Pronunciation attribution"
      className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] leading-snug text-muted-foreground"
    >
      {displayText && <span>{displayText}</span>}
      {creatorText && creatorText !== displayText && (
        <span>{creatorText}</span>
      )}
      {sourceText &&
        sourceText !== displayText &&
        sourceText !== creatorText && <span>{sourceText}</span>}
      {notices.map(([key, notice]) =>
        notice.text.trim() ? (
          <span key={key}>{notice.text.trim()}</span>
        ) : null
      )}
      <a
        href={recording.sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="text-brand hover:underline focus-visible:outline-2 focus-visible:outline-brand"
      >
        {sourceLabel}
      </a>
      <a
        href={recording.licenseUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="text-brand hover:underline focus-visible:outline-2 focus-visible:outline-brand"
      >
        {recording.license}
      </a>
      {extraLinks.map(link => (
        <a
          key={link.href}
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-brand hover:underline focus-visible:outline-2 focus-visible:outline-brand"
        >
          {link.label}
        </a>
      ))}
    </div>
  )
}
