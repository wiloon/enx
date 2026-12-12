'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useQueryClient } from '@tanstack/react-query'
import { apiService } from '@/services/api'
import { useIsAdmin } from '@/hooks/useIsAdmin'
import { offersPlans, shownLookupSource } from '@/lib/lookupAnswer'
import {
  canSwitch,
  createLookupFlow,
  initialLookupView,
} from '@/lib/lookupFlow'
import WordSearchForm from './WordSearchForm'
import WordResultCard from './WordResultCard'
import WordResultCardSkeleton from './WordResultCardSkeleton'
import ExplanationLanguageSwitch from './ExplanationLanguageSwitch'
import SaveExplanationLanguage from './SaveExplanationLanguage'
import PageHeader from '@/components/app/PageHeader'

function PlansLink() {
  return (
    <div className="mt-2">
      <Link
        href="/billing"
        className="rounded-sm font-medium text-brand underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring active:opacity-70"
      >
        See plans
      </Link>
    </div>
  )
}

export default function WordLookupPage() {
  const [searchWord, setSearchWord] = useState('')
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
        recorded: () => {
          void queryClient.invalidateQueries({ queryKey: ['word-list'] })
          void queryClient.invalidateQueries({ queryKey: ['stats-overview'] })
        },
      },
      setView
    )
  )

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

      {view.switchShown && (
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
          <SaveExplanationLanguage
            shown={answer?.kind === 'result' && answer.word.ExplanationLanguage}
            definitionShown={answer?.kind === 'result'}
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

      {answer?.kind === 'miss' && (
        <div className="py-8 text-center text-sm text-muted-foreground">
          No data found for &quot;{view.word}&quot;
        </div>
      )}
    </div>
  )
}
