import { useEffect, useId, useRef, useState } from 'react'
import { Volume2 } from 'lucide-react'
import { Card } from '@/components/ui/card'
import LookupCount from '@/components/app/LookupCount'
import { Button } from '@/components/ui/button'
import { englishPronunciation, selectPopoverSenses } from '@/lib/englishSenses'
import { formatPhonetic } from '@/lib/phonetic'
import {
  playWebPronunciation,
  type WebPronunciationRecording,
} from '@/lib/webPronunciation'
import { apiService } from '@/services/api'
import type { LookupWord } from '@/lib/lookupAnswer'
import PronunciationAttribution from './PronunciationAttribution'

interface WordResultCardProps {
  data: LookupWord
  // Admin-only: the lookup source to show beside the id (ADR-040).
  source?: string | null
  // The definition was made by the AI fallback (ADR-145): marked instead of
  // a source label.
  ai?: boolean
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
  source,
  ai,
  onLookUp,
}: WordResultCardProps) {
  const englishMode = data.ExplanationLanguage === 'en'
  const lemma = onLookUp && data.Lemma
  // An English answer links the lemma only where its note ends with it.
  const noteLemma = lemma && data.LemmaNote?.endsWith(lemma) ? lemma : undefined
  const phonetic = formatPhonetic(
    englishMode ? englishPronunciation(data) : data.Pronunciation
  )
  const senses = englishMode ? selectPopoverSenses(data.Senses ?? []) : []

  const spokenWord = data.Key || data.English
  const [attributionState, setAttributionState] = useState<{
    word: string
    recording: WebPronunciationRecording
    open: boolean
  } | null>(null)
  const attemptRef = useRef(0)
  const attributionId = useId()

  useEffect(() => {
    attemptRef.current += 1
    return () => {
      attemptRef.current += 1
    }
  }, [spokenWord])

  const attribution =
    attributionState?.word === spokenWord ? attributionState.recording : null
  const attributionOpen =
    attributionState?.word === spokenWord ? attributionState.open : false

  const handlePlayPronunciation = () => {
    const attempt = ++attemptRef.current
    setAttributionState(null)
    playWebPronunciation(spokenWord, { api: apiService }, (recording) => {
      if (attemptRef.current !== attempt) return
      setAttributionState({ word: spokenWord, recording, open: false })
    })
  }

  return (
    <Card className="gap-0 py-0">
      <div className="flex items-start justify-between gap-4 px-6 pt-6">
        <div className="min-w-0 space-y-1">
          <h2 className="text-3xl font-semibold tracking-tight break-words">
            {data.English}
          </h2>
          <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
            {phonetic && <span>{phonetic}</span>}
            {/* Same icon and hint as the extension's word popover. */}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={handlePlayPronunciation}
              aria-label="Play pronunciation"
              title="Play pronunciation"
              className="size-8 text-muted-foreground hover:text-brand"
            >
              <Volume2 aria-hidden="true" />
            </Button>
            {attribution && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  setAttributionState((current) =>
                    current && current.word === spokenWord
                      ? { ...current, open: !current.open }
                      : current
                  )
                }
                aria-expanded={attributionOpen}
                aria-controls={attributionId}
                className="h-7 px-2 text-xs text-muted-foreground hover:text-brand"
              >
                Audio credit
              </Button>
            )}
          </div>
          {attribution && attributionOpen && (
            <PronunciationAttribution
              id={attributionId}
              recording={attribution}
            />
          )}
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
          {ai && (
            <span
              title="Defined by AI"
              className="rounded-sm border px-1.5 py-0.5 font-medium"
            >
              AI
            </span>
          )}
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
