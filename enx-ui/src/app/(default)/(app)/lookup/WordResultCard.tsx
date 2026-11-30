import { Volume2 } from 'lucide-react'
import { Card } from '@/components/ui/card'
import LookupCount from '@/components/app/LookupCount'
import { Button } from '@/components/ui/button'
import { englishPronunciation, selectPopoverSenses } from '@/lib/englishSenses'
import { formatPhonetic } from '@/lib/phonetic'
import { playPronunciation } from '@/lib/pronunciation'
import type { LookupWord } from '@/lib/lookupAnswer'

interface WordResultCardProps {
  data: LookupWord
  // Admin-only: omit it and the Clear button is not rendered.
  onClear?: () => void
  clearing?: boolean
  // Admin-only: the lookup source to show beside the id (ADR-040).
  source?: string | null
  // Looks another word up: omit it and the base form is not linked.
  onLookUp?: (word: string) => void
}

// The base form, looking it up on this page: a button, as it has no URL of its
// own, dressed as a brand link.
function BaseFormLink({
  lemma,
  onLookUp,
}: {
  lemma: string
  onLookUp: (word: string) => void
}) {
  return (
    <button
      type="button"
      onClick={() => onLookUp(lemma)}
      className="cursor-pointer rounded-sm font-medium text-brand underline underline-offset-4 outline-none hover:decoration-2 focus-visible:ring-2 focus-visible:ring-ring active:opacity-70"
    >
      {lemma}
    </button>
  )
}

export default function WordResultCard({
  data,
  onClear,
  clearing = false,
  source,
  onLookUp,
}: WordResultCardProps) {
  const englishMode = data.ExplanationLanguage === 'en'
  const lemma = onLookUp && data.Lemma
  // An English answer links the lemma only where its note ends with it.
  const noteLemma =
    lemma && data.LemmaNote?.endsWith(lemma) ? lemma : undefined
  const phonetic = formatPhonetic(
    englishMode ? englishPronunciation(data) : data.Pronunciation
  )
  const senses = englishMode ? selectPopoverSenses(data.Senses ?? []) : []

  return (
    <Card className="gap-0 py-0">
      <div className="flex items-start justify-between gap-4 px-6 pt-6">
        <div className="min-w-0 space-y-1">
          <h2 className="text-3xl font-semibold tracking-tight break-words">
            {data.English}
          </h2>
          <div className="flex items-center gap-1 text-muted-foreground">
            {phonetic && <span>{phonetic}</span>}
            {/* Same icon and hint as the extension's word popover. */}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => playPronunciation(data.English)}
              aria-label="Play pronunciation"
              title="Play pronunciation"
              className="size-8 text-muted-foreground hover:text-brand"
            >
              <Volume2 aria-hidden="true" />
            </Button>
          </div>
          {englishMode && data.LemmaNote && (
            <p
              data-testid="lookup-lemma-note"
              className="text-sm break-words text-muted-foreground"
            >
              {noteLemma ? (
                <>
                  {data.LemmaNote.slice(0, -noteLemma.length)}
                  <BaseFormLink lemma={noteLemma} onLookUp={onLookUp!} />
                </>
              ) : (
                data.LemmaNote
              )}
            </p>
          )}
          {!englishMode && lemma && (
            <p className="text-sm break-words text-muted-foreground">
              Base form: <BaseFormLink lemma={lemma} onLookUp={onLookUp!} />
            </p>
          )}
        </div>
        {onClear && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onClear}
            disabled={clearing}
            className="shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            {clearing ? 'Clearing...' : 'Clear'}
          </Button>
        )}
      </div>

      {englishMode ? (
        senses.length > 0 ? (
          <ul
            data-testid="lookup-senses"
            className="space-y-3 px-6 pt-4 pb-6 text-lg leading-relaxed"
          >
            {senses.map((sense, index) => (
              <li key={`${sense.pos}-${index}-${sense.gloss}`}>
                <span className="text-muted-foreground">{sense.pos}</span>{' '}
                {sense.gloss}
                {sense.example && (
                  <span className="mt-1 block text-base text-muted-foreground italic">
                    {sense.example}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-6 pt-4 pb-6 text-muted-foreground">
            No definition found.
          </p>
        )
      ) : (
        data.Chinese && (
          <p className="px-6 pt-4 pb-6 text-lg leading-relaxed whitespace-pre-line">
            {data.Chinese}
          </p>
        )
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-6 py-3 text-xs text-muted-foreground">
        {data.LoadCount !== undefined && <LookupCount count={data.LoadCount} />}
        <span className="ml-auto flex min-w-0 items-center gap-3">
          {source && (
            <span title="Lookup source" className="text-muted-foreground">
              {source}
            </span>
          )}
          <span className="truncate font-mono">ID {data.Id}</span>
        </span>
      </div>
    </Card>
  )
}
