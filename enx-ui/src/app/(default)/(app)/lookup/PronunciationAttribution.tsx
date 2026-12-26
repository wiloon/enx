import {
  pronunciationSourceLabel,
  type PronunciationCreditText,
  type WebPronunciationRecording,
} from '@/lib/webPronunciation'

const linkClass =
  'break-all rounded-sm text-brand underline underline-offset-4 outline-none hover:decoration-2 focus-visible:ring-2 focus-visible:ring-ring'

function CreditLinks({ links }: { links?: string[] }) {
  if (!links?.length) return null
  return (
    <>
      {links.map((url) => (
        <span key={url} className="ml-1.5 inline-block">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            {url}
          </a>
        </span>
      ))}
    </>
  )
}

function CreditRow({
  label,
  value,
}: {
  label: string
  value: PronunciationCreditText
}) {
  if (!value.text && !value.links?.length) return null
  return (
    <div className="flex flex-wrap gap-x-1.5">
      <dt className="font-medium text-foreground/80">{label}:</dt>
      <dd className="min-w-0 break-words">
        {value.text}
        <CreditLinks links={value.links} />
      </dd>
    </div>
  )
}

export default function PronunciationAttribution({
  id,
  recording,
}: {
  id: string
  recording: WebPronunciationRecording
}) {
  const creatorLinks = Array.from(
    new Set([
      ...(recording.authorUrl ? [recording.authorUrl] : []),
      ...(recording.credit.creator.links ?? []),
    ])
  )
  const creatorText =
    recording.author &&
    recording.credit.creator.text &&
    recording.credit.creator.text !== recording.author
      ? `${recording.author} (${recording.credit.creator.text})`
      : recording.author || recording.credit.creator.text

  const notices = recording.credit.notices
    ? Object.entries(recording.credit.notices).sort(([a], [b]) =>
        a.localeCompare(b)
      )
    : []

  return (
    <section
      id={id}
      aria-label="Pronunciation attribution"
      className="mt-2 border-l-2 border-border pl-3 text-xs text-muted-foreground"
    >
      <dl className="space-y-1">
        <div className="flex flex-wrap gap-x-1.5">
          <dt className="font-medium text-foreground/80">Source:</dt>
          <dd className="min-w-0">
            <a
              href={recording.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              {pronunciationSourceLabel(recording.source)}
            </a>
          </dd>
        </div>

        <CreditRow
          label="Author"
          value={{ text: creatorText, links: creatorLinks }}
        />

        <div className="flex flex-wrap gap-x-1.5">
          <dt className="font-medium text-foreground/80">License:</dt>
          <dd className="min-w-0">
            <a
              href={recording.licenseUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              {recording.license}
            </a>
          </dd>
        </div>

        <CreditRow label="Credit" value={recording.credit.display} />
        <CreditRow label="File origin" value={recording.credit.source} />

        {notices.map(([name, notice]) => (
          <CreditRow key={name} label={name} value={notice} />
        ))}
      </dl>
    </section>
  )
}
