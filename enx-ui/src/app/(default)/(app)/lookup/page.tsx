'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { currentEdition } from '@/lib/runtimeEnv'
import { useQueryClient } from '@tanstack/react-query'
import { apiService } from '@/services/api'
import { useIsAdmin } from '@/hooks/useIsAdmin'
import { acknowledgeAiNotice, shouldShowAiNotice } from '@/lib/aiNotice'
import { offersPlans, shownLookupSource } from '@/lib/lookupAnswer'
import {
  LOOKUP_HANDOFF_PARAM,
  consumeLookupHandoff,
} from '@/lib/lookupHandoff'
import {
  canSwitch,
  createLookupFlow,
  initialLookupView,
  showLanguageControls,
  type LookupView,
} from '@/lib/lookupFlow'
import { Button } from '@/components/ui/button'
import WordSearchForm from './WordSearchForm'
import WordResultCard from './WordResultCard'
import WordResultCardSkeleton from './WordResultCardSkeleton'
import ExplanationLanguageSwitch from './ExplanationLanguageSwitch'
import SaveExplanationLanguage from './SaveExplanationLanguage'
import PageHeader from '@/components/app/PageHeader'

function PlansLink({
  href = '/billing',
  children = 'See plans',
}: {
  href?: string
  children?: string
}) {
  if (currentEdition() === 'cn') return null
  return (
    <div className="mt-2">
      <Link
        href={href}
        className="rounded-sm font-medium text-brand underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring active:opacity-70"
      >
        {children}
      </Link>
    </div>
  )
}

// What follows a miss: the AI word fallback, manual only (ADR-145).
function AiFallback({
  word,
  ai,
  canUse,
  onLookUp,
}: {
  word: string
  ai: LookupView['ai']
  canUse: boolean
  onLookUp: () => void
}) {
  if (!canUse || ai?.kind === 'not-entitled') {
    return (
      <PlansLink href="/billing?src=lookup-miss">
        Subscribe or top up to look up with AI
      </PlansLink>
    )
  }
  if (ai?.kind === 'found') return null
  const button = (
    <Button type="button" disabled={ai?.kind === 'pending'} onClick={onLookUp}>
      {ai?.kind === 'pending' ? 'Looking up with AI…' : 'Look up with AI'}
    </Button>
  )
  switch (ai?.kind) {
    case undefined:
    case 'pending':
      return <div className="mt-3">{button}</div>
    case 'none':
      return <p>The AI has no definition for &quot;{word}&quot; either.</p>
    case 'credit':
      return (
        <>
          <p>Your credits ran out.</p>
          <PlansLink href="/billing?src=ai-credit">
            Top up or subscribe
          </PlansLink>
        </>
      )
    case 'rate-limited':
      return <p>{ai.message ?? 'Too many AI lookups. Try again soon.'}</p>
    case 'unavailable':
      return (
        <>
          <p className="text-destructive">
            {ai.message ?? 'AI lookup is not available right now.'}
          </p>
          <div className="mt-3">{button}</div>
        </>
      )
  }
}

export default function WordLookupPage() {
  const searchParams = useSearchParams()
  const urlWord = searchParams?.get('word')?.trim() ?? ''
  const handoffToken = searchParams?.get(LOOKUP_HANDOFF_PARAM)?.trim() ?? ''
  const [syncedUrlWord, setSyncedUrlWord] = useState(urlWord)
  const [searchWord, setSearchWord] = useState(urlWord)
  if (urlWord !== syncedUrlWord) {
    setSyncedUrlWord(urlWord)
    setSearchWord(urlWord)
  }
  const queryClient = useQueryClient()
  const { isAdmin } = useIsAdmin()

  const [view, setView] = useState(initialLookupView)
  const [flow] = useState(() =>
    createLookupFlow(
      {
        read: (word, language) =>
          language
            ? apiService.dictionaryEntries(word, language)
            : apiService.dictionaryEntries(word),
        record: (id) => apiService.recordWordLookup(id),
        readPreferences: () => apiService.getPreferences(),
        aiWord: (word, language) =>
          language
            ? apiService.aiWord(word, language)
            : apiService.aiWord(word),
        aiNoticeDue: () => shouldShowAiNotice(apiService),
        ackAiNotice: () => acknowledgeAiNotice(apiService),
        recorded: () => {
          void queryClient.invalidateQueries({ queryKey: ['word-list'] })
          void queryClient.invalidateQueries({ queryKey: ['stats-overview'] })
        },
      },
      setView
    )
  )

  useEffect(() => {
    if (!handoffToken) return
    const consumed = consumeLookupHandoff(urlWord, handoffToken)
    if (typeof window !== 'undefined' && window.history?.replaceState) {
      const nextParams = new URLSearchParams(searchParams?.toString() ?? '')
      nextParams.delete(LOOKUP_HANDOFF_PARAM)
      const query = nextParams.toString()
      window.history.replaceState(
        window.history.state,
        '',
        query ? `/lookup?${query}` : '/lookup'
      )
    }
    if (consumed) {
      void flow.submit(urlWord)
    }
  }, [urlWord, handoffToken, searchParams, flow])

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    void flow.submit(searchWord)
  }

  // A base-form link is the same as typing the word and submitting it.
  const lookUpBaseForm = (lemma: string) => {
    setSearchWord(lemma)
    void flow.submit(lemma)
  }

  const { answer, error } = view

  return (
    <div className="container mx-auto max-w-2xl space-y-6 p-6 md:p-8">
      <PageHeader
        title="Word Lookup"
        description="Look up an English word without opening a page."
      />
      <WordSearchForm
        value={searchWord}
        onChange={setSearchWord}
        onSearch={handleSearch}
        pending={view.reading === 'search'}
      />

      {showLanguageControls(view) && (
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
          <SaveExplanationLanguage
            shown={
              answer?.kind === 'result'
                ? answer.word.ExplanationLanguage
                : undefined
            }
            saved={view.languageControls?.savedLanguage}
            onSaved={flow.savedLanguageChanged}
          />
          <ExplanationLanguageSwitch
            value={view.language}
            disabled={!canSwitch(view)}
            onChange={(language) => void flow.switchTo(language)}
          />
        </div>
      )}

      {view.reading && <WordResultCardSkeleton />}

      {error && (
        <div className="py-8 text-center text-sm text-destructive">
          {error.error}
          {offersPlans(error) && <PlansLink />}
        </div>
      )}

      {answer?.kind === 'result' && (
        <WordResultCard
          data={answer.word}
          onLookUp={lookUpBaseForm}
          source={isAdmin ? shownLookupSource(answer.word.Source) : null}
        />
      )}

      {answer?.kind === 'result' && answer.message && (
        <div className="text-sm text-destructive">
          {answer.message}
          {offersPlans(answer) && <PlansLink />}
        </div>
      )}

      {answer?.kind === 'no-answer' && (
        <div className="py-8 text-center text-sm text-destructive">
          The dictionary didn&apos;t answer. Please look it up again.
        </div>
      )}

      {answer?.kind === 'miss' && view.ai?.kind === 'found' && (
        <WordResultCard
          data={view.ai.word}
          onLookUp={lookUpBaseForm}
          source={null}
          ai
        />
      )}

      {answer?.kind === 'miss' &&
        view.ai?.kind === 'found' &&
        view.ai.message && (
          <div className="text-sm text-destructive">
            {view.ai.message}
            {offersPlans(view.ai) && <PlansLink />}
          </div>
        )}

      {answer?.kind === 'miss' && view.aiNotice && (
        <p className="rounded-sm border border-brand/25 bg-brand/10 p-2 text-xs text-brand">
          Looked up with AI. Only this word was sent to an AI provider.
          You&apos;ll only see this note once.
        </p>
      )}

      {answer?.kind === 'miss' && view.ai?.kind !== 'found' && (
        <div className="py-8 text-center text-sm text-muted-foreground">
          No data found for &quot;{view.word}&quot;
          {answer.aiFallback && (
            <AiFallback
              word={view.word}
              ai={view.ai}
              canUse={answer.aiFallback.canUse}
              onLookUp={() => void flow.lookUpWithAi()}
            />
          )}
        </div>
      )}
    </div>
  )
}
