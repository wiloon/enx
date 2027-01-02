'use client'

import { useEffect } from 'react'
import { currentEdition } from '@/lib/runtimeEnv'
import { navigateFully } from '@/lib/navigation'
import { welcomeLanding } from '@/lib/onboarding'
import { useIsMutating, useQuery } from '@tanstack/react-query'
import { useAuthContext } from '@/auth/context'
import { useSavePreference } from '@/hooks/useSavePreference'
import { PREFERENCES_KEY } from '@/lib/preferences'
import { useExtensionStatus } from '@/hooks/useExtensionStatus'
import { apiService } from '@/services/api'
import ExtensionBanner from '@/components/app/home/ExtensionBanner'
import HomeLookupForm from '@/components/app/home/HomeLookupForm'
import OnboardingChecklist from '@/components/app/home/OnboardingChecklist'
import PlanCard from '@/components/app/home/PlanCard'
import StatStrip from '@/components/app/home/StatStrip'
import PageHeader from '@/components/app/PageHeader'
import { unwrap } from '@/lib/apiResult'

// App home (ADR-027): a status-driven workbench, not a directory of features
// -- the sidebar already navigates. Two forms, picked by whether this user
// has anything of their own yet.
//
// The returning user's first block is their own numbers (ADR-028's
// `overview`). It used to be "Continue reading", a list of pasted documents:
// that answered "which file would you like to reopen", which /reader already
// answers better, and it made the reader -- one of several ways in, and not
// the main one -- look like the product.
export default function AppHome() {
  const { isLoaded, isSignedIn, subject, user } = useAuthContext()
  if (!isLoaded || !isSignedIn || !subject) return null
  return (
    <AccountHome key={subject} subject={subject} username={user?.username} />
  )
}

function AccountHome({
  subject,
  username,
}: {
  subject: string
  username?: string
}) {
  const china = currentEdition() === 'cn'
  const extensionStatus = useExtensionStatus()

  // Whether this user has done anything yet. The word list is the broadest
  // signal available in one request: it grows from a lookup anywhere -- the
  // extension, /lookup or /reader -- so it says "has read with Catglish",
  // not "has used one particular surface".
  const {
    data: overview,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ['stats-overview', subject],
    queryFn: async () => {
      const resp = await apiService.getStatsOverview()
      return unwrap(resp, 'Failed to load statistics')
    },
  })

  const hasData = (overview?.vocab.total ?? 0) > 0
  const preferences = useQuery({
    queryKey: [...PREFERENCES_KEY, subject],
    staleTime: 0,
    queryFn: async () => {
      const resp = await apiService.getPreferences()
      return unwrap(resp, 'Failed to load preferences')
    },
    enabled: !china && !isLoading && !isError && !hasData,
  })
  // Use Welcome's account-based rule, including legacy users with lookups.
  // Only Home redirects: billing and extension sign-in keep their destination.
  const needsGuide = !china && !isLoading && !isError && !hasData
  const landing = welcomeLanding({
    signedIn: true,
    fromInstall: false,
    fromHome: true,
    onboardingOutcome: preferences.data?.onboardingOutcome?.effective,
    onboardingCompleted:
      hasData ||
      (preferences.isError
        ? false
        : preferences.data?.onboardingCompleted?.effective),
    hasLookedUp: isLoading || isError ? undefined : hasData,
  })
  useEffect(() => {
    // /welcome follows the UI language choice, Home is English-only: a full
    // page load gives each its own document language.
    if (needsGuide && landing === 'steps') navigateFully('/welcome', 'replace')
  }, [needsGuide, landing])
  const dismissal = preferences.data?.homeOnboardingChecklistDismissed
  const saveDismissal = useSavePreference('homeOnboardingChecklistDismissed', {
    subject,
  })
  const savingDismissal =
    useIsMutating({
      mutationKey: [
        ...PREFERENCES_KEY,
        subject,
        'homeOnboardingChecklistDismissed',
      ],
    }) > 0
  const showOnboarding =
    needsGuide && landing === 'done' && dismissal?.effective !== true
  const canDismiss =
    preferences.isSuccess &&
    dismissal?.editable === true &&
    dismissal.effective === false
  const name = username ? `, ${username}` : ''

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6 md:p-8">
      <PageHeader
        title={
          <>
            {hasData ? 'Welcome back' : 'Welcome'}
            {name}!
          </>
        }
        actions={hasData ? <HomeLookupForm /> : undefined}
      />

      {needsGuide && landing !== 'done' ? (
        <p role="status" className="text-sm text-muted-foreground">
          Opening your setup guide…
        </p>
      ) : showOnboarding ? (
        <OnboardingChecklist
          status={extensionStatus}
          onDismiss={canDismiss ? () => saveDismissal.mutate(true) : undefined}
          dismissPending={savingDismissal || preferences.isFetching}
          dismissFailed={saveDismissal.isError}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
          <StatStrip subject={subject} />
          <PlanCard subject={subject} />
        </div>
      )}

      {/* The onboarding card is the only prominent block in its form; its
          first step is the install (ADR-027). Held while loading so the
          banner doesn't flash before the card. */}
      {!china && !isLoading && !needsGuide && (
        <ExtensionBanner status={extensionStatus} />
      )}
    </div>
  )
}
