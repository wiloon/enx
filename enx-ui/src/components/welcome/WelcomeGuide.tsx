'use client'

import type { LearningModeShortcut } from '@/lib/enxExtension'
import { ReadWithCatglishChip } from '@/components/ReadWithCatglishChip'
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Circle,
  CircleCheck,
  CircleDot,
  CircleSlash,
} from 'lucide-react'
import { useAuthContext } from '@/auth/context'
import { PREFERENCES_KEY } from '@/lib/preferences'
import { useExtensionStatusPoll } from '@/hooks/useExtensionStatusPoll'
import { useLearningModeMark } from '@/hooks/useLearningModeMark'
import { useLookedUpMark } from '@/hooks/useLookedUpMark'
import { apiService } from '@/services/api'
import { isChromium, webStoreUrl } from '@/lib/enxExtension'
import {
  onboardingComplete,
  onboardingSteps,
  welcomeLanding,
  welcomePanel,
  type OnboardingStep,
  type WelcomeLanding,
} from '@/lib/onboarding'
import { RECOMMENDED_SITES } from '@/lib/recommendedSites'
import { SITE } from '@/lib/site'
import { navigateFully } from '@/lib/navigation'
import SampleArticle from '@/components/reader/SampleArticle'
import InstallWalkthrough from './InstallWalkthrough'
import WordLookupIllustration from './WordLookupIllustration'
import BrandMark from '@/components/site/BrandMark'
import HomeLink from '@/components/site/HomeLink'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage } from '@/lib/uiLanguage'
import type { UiLanguage } from '@/lib/uiLanguage'
import UiLanguageSwitch from '@/components/site/UiLanguageSwitch'
import { Button } from '@/components/ui/button'
import { unwrap } from '@/lib/apiResult'
import type { PreferencesData } from '@/types'
import type { TrialTerms } from '@/lib/trialTerms'

// How often /welcome asks the extension for its status and re-reads the
// user's lookups while waiting on a step (ADR-047 Decision 2).
const POLL_MS = 2000
const PIN_SKIPPED_KEY = 'enx.onboarding.pinSkipped'
const subscribeToPinSkip = () => () => {}
const serverPinSkipped = () => false
const readPinSkipped = () => {
  try {
    return localStorage.getItem(PIN_SKIPPED_KEY) === 'true'
  } catch {
    return false
  }
}

// One boolean: the try step was completed in this tab. Guide progress only; it
// holds no word or lookup history (ADR-095).
const TRIED_KEY = 'enx.onboarding.tried'
const readTried = () => {
  try {
    return sessionStorage.getItem(TRIED_KEY) === 'true'
  } catch {
    return false
  }
}

const clearSavedTried = () => {
  try {
    sessionStorage.removeItem(TRIED_KEY)
  } catch {
    // Nothing saved to clear.
  }
}

const FINAL_LANDINGS: ReadonlySet<WelcomeLanding> = new Set(['steps', 'done'])

// The first-run guide (ADR-047). Every step is ticked from real state; the
// sample article sits beside the steps and is never auto-enabled -- the user
// turns learning mode on from the toolbar, the habit they need on every
// other site.
export default function WelcomeGuide({
  fromInstall,
  pollMs = POLL_MS,
  trialTerms = { status: 'unknown' },
}: {
  fromInstall: boolean
  pollMs?: number
  /** Sign-up trial copy for the sign-in step (#1238 / ADR-048). */
  trialTerms?: TrialTerms
}) {
  const router = useRouter()
  const t = useTranslations('Welcome')
  const locale = useLocale() as UiLanguage
  const home = hrefInUiLanguage('/', locale, currentUiDefaultLanguage())
  const { isLoaded, isSignedIn, subject } = useAuthContext()
  const signedIn =
    !isLoaded || (isSignedIn && !subject) ? undefined : isSignedIn
  const learningMark = useLearningModeMark()
  const lookedUpMark = useLookedUpMark()
  const [latched, setLatched] = useState(false)
  const [spent, setSpent] = useState(false)
  const savedTried = useSyncExternalStore(
    subscribeToPinSkip,
    readTried,
    serverPinSkipped
  )
  const tried = (latched || savedTried) && !spent
  const learningEnabled = learningMark || tried
  const [skippedThisVisit, setPinSkipped] = useState(false)
  const savedPinSkipped = useSyncExternalStore(
    subscribeToPinSkip,
    readPinSkipped,
    serverPinSkipped
  )
  const pinSkipped = skippedThisVisit || savedPinSkipped

  const queryClient = useQueryClient()
  const [locked, setLocked] = useState<WelcomeLanding | null>(null)
  // Once finished, stays finished: turning learning mode off afterwards must
  // not bring the steps back. Only a signed-in user can finish.
  const [reachedDone, setReachedDone] = useState(false)
  const preferencesQuery = {
    queryKey: [...PREFERENCES_KEY, subject],
    queryFn: async () => {
      const resp = await apiService.getPreferences()
      return unwrap(resp, 'Failed to load preferences')
    },
  }
  const preferences = useQuery({
    ...preferencesQuery,
    enabled: signedIn === true,
  })

  // Lookups ever made: the word list grows from a lookup anywhere (same
  // signal as Home, ADR-027).
  const lookups = useQuery({
    queryKey: ['stats-overview', subject],
    queryFn: async () => {
      const resp = await apiService.getStatsOverview()
      return unwrap(resp, 'Failed to load statistics')
    },
    enabled: signedIn === true,
    // Only a user still on the guide is waiting for their first lookup.
    refetchInterval: (query) =>
      reachedDone ||
      locked !== 'steps' ||
      (query.state.data?.vocab.total ?? 0) > 0
        ? false
        : pollMs,
  })

  // A failed read counts as "new user": the guide shows once more, which is
  // the cheap mistake (Decision 1a).
  const onboardingCompleted = preferences.isError
    ? false
    : preferences.data?.onboardingCompleted?.effective
  const hasLookedUp = lookups.isError
    ? false
    : lookups.data
      ? lookups.data.vocab.total > 0
      : undefined
  // Account history alone decides returning users; the page mark and saved
  // progress only tick the guide's try items.
  const lookedUp = (hasLookedUp ?? false) || lookedUpMark || tried

  // Decided once: a new user's first lookup must not bypass the remaining
  // steps or the completion write.
  const computed = welcomeLanding({
    signedIn,
    fromInstall,
    onboardingCompleted,
    onboardingOutcome: preferences.data?.onboardingOutcome?.effective,
    hasLookedUp,
  })
  if (locked === null && FINAL_LANDINGS.has(computed)) setLocked(computed)
  // The locked landing only holds while the visitor stays signed in.
  const landing = signedIn === true ? (locked ?? computed) : computed

  const complete = onboardingComplete({
    learningEnabled,
    hasLookedUp: lookedUp,
  })
  if (!reachedDone && signedIn === true && landing === 'steps' && complete)
    setReachedDone(true)
  const finished = signedIn === true && (landing === 'done' || reachedDone)

  // A visitor who has turned learning on and looked a word up keeps both try
  // items for this tab, even if learning mode goes off again.
  const sawBothMarks = signedIn === false && learningMark && lookedUpMark
  if (sawBothMarks && !latched) setLatched(true)
  useEffect(() => {
    if (!sawBothMarks) return
    try {
      sessionStorage.setItem(TRIED_KEY, 'true')
    } catch {
      // Keep the latch in memory for this page.
    }
  }, [sawBothMarks])

  const extension = useExtensionStatusPoll({
    watchToolbar: (landing === 'steps' || landing === 'sign-in') && !pinSkipped,
    intervalMs: pollMs,
    live: finished,
    watchShortcut: !learningEnabled,
    watchAccountRequirement: signedIn === false,
  })

  const progress = onboardingSteps(
    {
      installed: extension?.installed ?? false,
      signedIn: signedIn === true,
      requiresSignInForLearningMode: extension?.requiresSignInForLearningMode,
      isOnToolbar: extension?.isOnToolbar ?? false,
      pinSkipped,
      learningEnabled,
      hasLookedUp: lookedUp,
    },
    landing === 'sign-in' ? 'signed-out' : 'full'
  )
  // Only a signed-in user reaches the finished view.
  const setupStatus = onboardingSteps(
    {
      installed: extension?.installed ?? false,
      signedIn: true,
      isOnToolbar: extension?.isOnToolbar ?? false,
      pinSkipped,
      learningEnabled: false,
      hasLookedUp: false,
    },
    'check'
  )

  const refreshPreferences = () =>
    queryClient.invalidateQueries({
      queryKey: preferencesQuery.queryKey,
      exact: true,
    })

  // Resolve the capability from a confirmed response, including an initial
  // read still in flight when the user chooses to leave.
  const saveOutcome = async (outcome: 'skipped' | 'completed') => {
    const current =
      queryClient.getQueryData<PreferencesData>(preferencesQuery.queryKey) ??
      (await queryClient.fetchQuery<PreferencesData>(preferencesQuery))
    if (
      outcome === 'skipped' &&
      current.onboardingOutcome?.effective === 'completed'
    )
      return
    const response = await apiService.updatePreferences({
      onboardingCompleted: true,
      ...(current.onboardingOutcome ? { onboardingOutcome: outcome } : {}),
    })
    if (!response.success) throw new Error(response.error || 'Failed to save')
    if (response.data) {
      await queryClient.cancelQueries({
        queryKey: preferencesQuery.queryKey,
        exact: true,
      })
      queryClient.setQueryData(preferencesQuery.queryKey, response.data)
    }
  }

  const recordCompleted = useMutation({
    mutationFn: () => saveOutcome('completed'),
    retry: 1,
    // Saved progress must be spent even if the guide unmounts during the write.
    onSuccess: clearSavedTried,
    onSettled: refreshPreferences,
  })
  const { mutate: record, isIdle: notYetRecorded } = recordCompleted
  useEffect(() => {
    if (reachedDone && signedIn === true && notYetRecorded) record()
  }, [reachedDone, signedIn, notYetRecorded, record])

  // Saved try progress is spent once the completion write lands, or when the
  // account history already identifies a returning user.
  const clearTried = recordCompleted.isSuccess || landing === 'done'
  if (clearTried && !spent) setSpent(true)
  const returningUser = landing === 'done'
  useEffect(() => {
    if (returningUser) clearSavedTried()
  }, [returningUser])

  // A failed write still leaves: the guide showing once more is the cheap
  // mistake (Decision 1a).
  const recordSkipped = async () => {
    // Finished setup or known account history needs no skip write.
    if (finished || hasLookedUp) return
    try {
      await saveOutcome('skipped')
    } catch {
      // A failed read or write must still allow the visitor to leave.
    }
    void refreshPreferences()
  }

  // A visitor goes home, not to /app: /app would send them to sign in and
  // back here (ADR-047 #872). Unknown sign-in status counts as signed out.
  const skipSetup = async () => {
    if (signedIn !== true) {
      router.push(home)
      return
    }
    await recordSkipped()
    navigateFully('/app')
  }

  // The brand mark counts as Skip setup but always lands home (ADR-047
  // #1100). A visitor, or a modified click, is left to the plain link.
  const leaveByBrandMark = (e: MouseEvent<HTMLAnchorElement>) => {
    if (signedIn !== true || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
      return
    e.preventDefault()
    void recordSkipped().then(() => router.push(home))
  }

  const returnTo = fromInstall ? '/welcome?src=install' : '/welcome'

  // Until detection answers, do not guess whether installation is done.
  // A confirmed visitor can always reach both account actions (ADR-164).
  const accountEntries = signedIn === false
  const stepList = (steps: OnboardingStep[], onSkipPin?: () => void) =>
    extension === undefined ? (
      <div className="space-y-5">
        <p
          role="status"
          aria-label={t('checkingExtensionLabel')}
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <span
            aria-hidden="true"
            className="size-4 animate-spin rounded-full border-2 border-brand/20 border-t-brand motion-reduce:animate-none"
          />
          {t('checkingExtension')}
        </p>
        {accountEntries && (
          <AccountEntries
            returnTo={returnTo}
            trialTerms={trialTerms}
            current={false}
          />
        )}
      </div>
    ) : (
      <StepList
        steps={
          signedIn === undefined
            ? steps.filter((step) => step.id !== 'sign-in')
            : steps
        }
        returnTo={returnTo}
        onSkipPin={onSkipPin}
        shortcut={extension?.shortcut}
        trialTerms={trialTerms}
        expandAccount={accountEntries}
      />
    )
  const skipPin = () => {
    setPinSkipped(true)
    try {
      localStorage.setItem(PIN_SKIPPED_KEY, 'true')
    } catch {
      // Keep the skip for this visit when storage is unavailable.
    }
  }

  // The status goes unknown again whenever `live` flips (steps -> finished);
  // keep the last answer so the article is not remounted mid-lookup (#1101).
  const [lastInstalled, setLastInstalled] = useState<boolean>()
  if (extension !== undefined && extension.installed !== lastInstalled)
    setLastInstalled(extension.installed)
  const installed = extension?.installed ?? lastInstalled

  // Wait for account history on install arrivals before showing the guide.
  const computedPanel = welcomePanel({
    signedIn,
    landing,
    fromInstall,
    installed,
  })
  const [hasShownArticle, setHasShownArticle] = useState(false)
  if (!hasShownArticle && computedPanel === 'sample-article')
    setHasShownArticle(true)
  const keepArticle =
    hasShownArticle && landing === 'loading' && installed === true
  const holding = fromInstall && landing === 'loading' && !keepArticle
  const panel = keepArticle ? 'sample-article' : computedPanel

  return (
    <>
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 pt-6 font-semibold md:px-10">
        <HomeLink
          className="flex items-center gap-2 rounded-sm transition-opacity hover:opacity-80 active:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          onClick={leaveByBrandMark}
          language={locale}
        >
          <BrandMark />
        </HomeLink>
        <UiLanguageSwitch
          variant="bar"
          className="inline-flex rounded-sm text-sm font-medium text-muted-foreground transition-colors hover:text-foreground active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        />
      </header>
      <div
        className={`mx-auto grid w-full gap-10 p-6 md:p-10 ${panel !== 'none' ? 'max-w-6xl md:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]' : 'max-w-xl'}`}
      >
        <section className="space-y-6">
          {holding ? (
            <LoadingSpinner />
          ) : finished ? (
            <Finished
              setupStatus={stepList(setupStatus.steps)}
              shortcut={extension?.shortcut}
            />
          ) : landing === 'sign-in' || landing === 'steps' || keepArticle ? (
            <>
              <h1 className="text-2xl font-bold">
                {t('title', { site: SITE.name })}
              </h1>
              {stepList(progress.steps, skipPin)}
              {signedIn === true && landing === 'steps' && (
                <ReadingChoices
                  onDashboard={(event) => {
                    if (
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    )
                      return
                    event.preventDefault()
                    void skipSetup()
                  }}
                />
              )}
              <SkipSetup onClick={skipSetup} signedIn={signedIn === true} />
            </>
          ) : (
            <>
              <h1 className="text-2xl font-bold">
                {t('title', { site: SITE.name })}
              </h1>
              <Loading />
              <SkipSetup onClick={skipSetup} signedIn={signedIn === true} />
            </>
          )}
        </section>

        {panel === 'pending' && (
          <div aria-hidden="true" data-testid="welcome-panel-pending" />
        )}
        {panel === 'install-walkthrough' && <InstallWalkthrough />}
        {panel === 'sample-article' && (
          <section className="space-y-4" aria-label={t('sampleArticleLabel')}>
            <SampleArticle titleAs="h2" />
          </section>
        )}
        {panel === 'word-lookup-illustration' && <WordLookupIllustration />}
      </div>
    </>
  )
}

function StepList({
  steps,
  returnTo,
  onSkipPin,
  shortcut,
  trialTerms,
  expandAccount = false,
}: {
  steps: OnboardingStep[]
  returnTo: string
  /** Without it, the pin step offers no Skip. */
  onSkipPin?: () => void
  shortcut?: LearningModeShortcut
  trialTerms: TrialTerms
  /** Keep the account row open before it is the current step. */
  expandAccount?: boolean
}) {
  const nextId = steps.find((step) => step.status === 'todo')?.id
  const [showSkippedPin, setShowSkippedPin] = useState(false)
  const t = useTranslations('Onboarding')
  return (
    <ol className="space-y-5">
      {steps.map((step) => {
        const title = t(step.titleKey, { site: SITE.name })
        return (
          <li
            key={step.id}
            className="flex gap-3 text-sm"
            aria-current={step.id === nextId ? 'step' : undefined}
          >
            <StepIcon status={step.status} current={step.id === nextId} />
            <div className="min-w-0 flex-1 space-y-2">
              {step.id === 'pin' && step.status === 'skipped' && !onSkipPin ? (
                <button
                  type="button"
                  aria-expanded={showSkippedPin}
                  onClick={() => setShowSkippedPin((shown) => !shown)}
                  className="font-medium text-muted-foreground hover:text-foreground active:opacity-80 focus-visible:outline-2 focus-visible:outline-brand"
                >
                  {title}
                </button>
              ) : (
                <p
                  className={
                    step.id === nextId
                      ? 'font-medium text-foreground'
                      : step.status === 'skipped'
                        ? 'font-medium text-muted-foreground'
                        : 'text-muted-foreground'
                  }
                >
                  {title}
                </p>
              )}
              {(step.id === nextId ||
                (step.id === 'sign-in' && expandAccount) ||
                (step.id === 'pin' &&
                  step.status === 'skipped' &&
                  !onSkipPin &&
                  showSkippedPin)) && (
                <StepDetail
                  id={step.id}
                  signInFirst={step.titleKey === 'signIn'}
                  current={step.id === nextId}
                  returnTo={returnTo}
                  onSkipPin={onSkipPin}
                  shortcut={shortcut}
                  trialTerms={trialTerms}
                />
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function StepIcon({
  status,
  current,
}: {
  status: OnboardingStep['status']
  current: boolean
}) {
  const t = useTranslations('Welcome')
  if (status === 'done') {
    return (
      <span className="mt-0.5 shrink-0" aria-label={t('stepDone')}>
        <Check aria-hidden className="size-4 text-brand" />
      </span>
    )
  }
  if (status === 'skipped') {
    return (
      <span className="mt-0.5 shrink-0" aria-label={t('stepSkipped')}>
        <CircleSlash aria-hidden className="size-4 text-muted-foreground" />
      </span>
    )
  }
  if (current) {
    return (
      <span className="mt-0.5 shrink-0" aria-label={t('stepCurrent')}>
        <CircleDot aria-hidden className="size-4 text-brand" />
      </span>
    )
  }
  return (
    <span className="mt-0.5 shrink-0" aria-label={t('stepTodo')}>
      <Circle aria-hidden className="size-4 text-muted-foreground" />
    </span>
  )
}

function StepDetail({
  id,
  signInFirst,
  current,
  returnTo,
  onSkipPin,
  shortcut,
  trialTerms,
}: {
  id: OnboardingStep['id']
  signInFirst: boolean
  current: boolean
  returnTo: string
  onSkipPin?: () => void
  shortcut?: LearningModeShortcut
  trialTerms: TrialTerms
}) {
  const t = useTranslations('Welcome')
  switch (id) {
    case 'install':
      return <InstallButton />
    case 'sign-in':
      return (
        <AccountEntries
          returnTo={returnTo}
          trialTerms={trialTerms}
          current={current}
          signInFirst={signInFirst}
        />
      )
    case 'pin':
      return (
        <div className="space-y-2">
          <p className="text-muted-foreground">
            {t('pinHelp', { site: SITE.name })}
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element -- a static
              illustration from public/, nothing to optimize */}
          <img
            src="/onboarding/pin-icon.svg"
            alt={t('pinAlt', { site: SITE.name })}
            width={360}
            height={200}
            className="w-full max-w-sm rounded-md border"
          />
          {onSkipPin && (
            <Button variant="ghost" size="sm" onClick={onSkipPin}>
              {t('skipPin')}
            </Button>
          )}
        </div>
      )
    case 'enable':
      return (
        <div className="space-y-3">
          <ReadingInstructions shortcut={shortcut} />
          {/* eslint-disable-next-line @next/next/no-img-element -- static illustration */}
          <img
            src="/onboarding/read-with-catglish.svg"
            alt={t('enableAlt', { site: SITE.name })}
            width={360}
            height={200}
            className="w-full max-w-sm rounded-md border"
          />
        </div>
      )
    case 'look-up':
      return (
        <p className="text-muted-foreground">
          <span className="hidden md:inline">{t('lookUpRight')}</span>
          <span className="md:hidden">{t('lookUpBelow')}</span>
        </p>
      )
    default:
      return null
  }
}

// "Create free account" and "Sign in" with the credits line (ADR-047 #1016,
// #1238). Outline and secondary until the account step is current (ADR-164).
function AccountEntries({
  returnTo,
  trialTerms,
  current,
  signInFirst = false,
}: {
  returnTo: string
  trialTerms: TrialTerms
  current: boolean
  signInFirst?: boolean
}) {
  const t = useTranslations('Welcome')
  const redirect = encodeURIComponent(returnTo)
  // Trial copy from GET /api/billing/trial-terms (#1238 /
  // ADR-048): amount+length when known, the generic sentence when unknown, and
  // no line when the trial is off.
  const creditsLine =
    trialTerms.status === 'terms'
      ? t('creditsTerms', {
          amount: trialTerms.amount,
          days: trialTerms.ttlDays,
        })
      : trialTerms.status === 'unknown'
        ? t('creditsUnknown')
        : null
  // The account pages are English-only: plain anchors give them a document
  // of their own, with the right <html lang> (a client navigation would keep
  // this page's).
  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted-foreground">
        {t(signInFirst ? 'returningAccountIntro' : 'accountIntro', {
          site: SITE.name,
        })}
      </p>
      {creditsLine ? (
        <p className="text-muted-foreground">{creditsLine}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {signInFirst && (
          <Button asChild variant={current ? 'brand' : 'outline'}>
            <a href={`/sign-in?redirect_url=${redirect}`}>
              {t('signInButton')}
            </a>
          </Button>
        )}
        <Button asChild variant={current && !signInFirst ? 'brand' : 'outline'}>
          <a href={`/sign-up?redirect_url=${redirect}`}>
            {t('createAccountButton')}
          </a>
        </Button>
      </div>
      {!signInFirst && (
        <p className="text-muted-foreground">
          {t.rich('haveAccount', {
            link: (chunks) => (
              <a
                href={`/sign-in?redirect_url=${redirect}`}
                className="rounded-sm font-medium text-brand underline underline-offset-4 hover:decoration-2 active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
              >
                {chunks}
              </a>
            ),
          })}
        </p>
      )}
    </div>
  )
}

function InstallButton() {
  const t = useTranslations('Welcome')
  const storeUrl = webStoreUrl()
  const [chromium] = useState(
    () => typeof navigator === 'undefined' || isChromium(navigator.userAgent)
  )
  return (
    <div className="space-y-2">
      <p className="text-muted-foreground">
        {t('installIntro', { site: SITE.name })}
      </p>
      {storeUrl ? (
        <>
          <Button
            asChild
            variant="brand"
            size="sm"
            className="active:opacity-80"
          >
            <a href={storeUrl} target="_blank" rel="noopener noreferrer">
              {t('addToChrome')}
            </a>
          </Button>
          <p className="rounded-md border border-warning bg-warning-muted p-3 text-warning-foreground">
            {t('enhancedProtectionNote', { site: SITE.name })}
          </p>
        </>
      ) : (
        <Button variant="brand" size="sm" disabled>
          {t('comingSoon')}
        </Button>
      )}
      <p className="text-muted-foreground">
        {t.rich('offlineHelp', {
          link: (chunks) => (
            <a
              href="/help/install/offline"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-sm text-brand hover:underline active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              {chunks}
            </a>
          ),
        })}
      </p>
      {!chromium && (
        <p className="text-muted-foreground">
          {t('needsChromium', { site: SITE.name })}
        </p>
      )}
    </div>
  )
}

function LoadingSpinner() {
  const t = useTranslations('Welcome')
  return (
    <p
      role="status"
      aria-label={t('loadingLabel')}
      className="flex justify-center"
    >
      <span
        aria-hidden="true"
        className="size-5 animate-spin rounded-full border-2 border-brand/20 border-t-brand motion-reduce:animate-none"
      />
    </p>
  )
}

function Loading() {
  const t = useTranslations('Welcome')
  return <p className="text-sm text-muted-foreground">{t('loading')}</p>
}

// Findable but not encouraged: muted and always underlined, never brand
// colour or a filled button (ADR-047 #872).
function SkipSetup({
  onClick,
  signedIn,
}: {
  onClick: () => void
  signedIn: boolean
}) {
  const t = useTranslations('Welcome')
  return (
    <div className="space-y-1 text-sm text-muted-foreground">
      <button
        type="button"
        onClick={onClick}
        className="rounded-sm underline underline-offset-4 transition-colors hover:text-foreground active:text-foreground/80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        {t('skipSetup')}
      </button>
      {signedIn && <p className="text-muted-foreground">{t('finishLater')}</p>}
    </div>
  )
}

function ShortcutHint({ shortcut }: { shortcut?: LearningModeShortcut }) {
  const t = useTranslations('Welcome')
  return shortcut?.bound ? (
    <p className="text-xs text-muted-foreground">
      {t('shortcutHint', { key: shortcut.key })}
    </p>
  ) : null
}

function ReadingInstructions({
  finished = false,
  shortcut,
}: {
  finished?: boolean
  shortcut?: LearningModeShortcut
}) {
  const t = useTranslations('Welcome')
  return (
    <div className="space-y-1.5">
      <p className={finished ? 'text-sm' : 'text-muted-foreground'}>
        {t.rich(finished ? 'finishedHelp' : 'enableHelp', {
          site: SITE.name,
          chip: () => <ReadWithCatglishChip />,
        })}
      </p>
      <ShortcutHint shortcut={shortcut} />
    </div>
  )
}

// The setup status list sits above the heading (ADR-047 #873).
function Finished({
  setupStatus,
  shortcut,
}: {
  setupStatus: ReactNode
  shortcut?: LearningModeShortcut
}) {
  const t = useTranslations('Welcome')
  return (
    <>
      {setupStatus}
      <h1 className="flex items-center gap-2 text-2xl font-bold">
        <CircleCheck
          className="size-6 shrink-0 text-brand"
          aria-hidden="true"
        />
        {t('allSet')}
      </h1>
      <ReadingInstructions finished shortcut={shortcut} />
      <ReadingChoices />
    </>
  )
}

function ReadingChoices({
  onDashboard,
}: {
  onDashboard?: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  const t = useTranslations('Welcome')
  const linkCopy = useTranslations('Link')
  return (
    <>
      <div className="space-y-2">
        <h2 className="text-sm font-semibold">{t('somethingToRead')}</h2>
        <ul className="space-y-2 text-sm">
          {RECOMMENDED_SITES.map((site) => (
            <li key={site.url}>
              <a
                href={site.url}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-brand underline-offset-4 hover:underline"
              >
                {site.name}
                <ArrowUpRight
                  className="ml-1 inline size-3.5"
                  aria-hidden="true"
                />
                <span className="sr-only"> {linkCopy('opensInNewTab')}</span>
              </a>
              <span className="text-muted-foreground">
                {' '}
                —{' '}
                {t(`siteDescriptions.${site.name}` as Parameters<typeof t>[0])}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <Button asChild variant={onDashboard ? 'outline' : 'brand'}>
        {/* English-only: a plain anchor loads its own document. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a
          href="/app"
          onClick={onDashboard}
          data-no-progress={onDashboard ? true : undefined}
        >
          {t('dashboard')}
          <ArrowRight aria-hidden="true" />
        </a>
      </Button>
    </>
  )
}
