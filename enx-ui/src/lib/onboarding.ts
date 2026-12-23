// First-run onboarding (ADR-047). One step model shared by /welcome and the
// Home checklist (ADR-027): each step is ticked from real state, not from
// which screen the user clicked through, so a user who already did a step
// (signed in, or had Chrome pin the icon) sees it ticked on arrival.

export interface OnboardingState {
  installed: boolean
  signedIn: boolean
  requiresSignInForLearningMode?: boolean
  isOnToolbar: boolean
  /** The user pressed "Skip" on the pin step. */
  pinSkipped: boolean
  /** The extension marked this tab <html data-enx-learning="on">. */
  learningEnabled: boolean
  /** The user has looked up at least one word, ever. */
  hasLookedUp: boolean
}

export type OnboardingStepId =
  'install' | 'sign-in' | 'pin' | 'enable' | 'look-up'

export type OnboardingStepStatus = 'todo' | 'done' | 'skipped'

export interface OnboardingStep {
  id: OnboardingStepId
  status: OnboardingStepStatus
  titleKey: OnboardingTitleKey
}

export interface OnboardingProgress {
  steps: OnboardingStep[]
  /** The first step still to do; null once every step is done or skipped. */
  current: OnboardingStepId | null
  /** Learning mode is on and a word was looked up (Decision 3). */
  complete: boolean
}

// The step titles (ADR-047 Decision 6) as message keys: the Onboarding
// namespace of the message files holds the words, so this module stays free of
// the UI framework. /welcome and Home resolve them (Home always in English).
export type OnboardingTitleKey =
  | 'install'
  | 'installDone'
  | 'signIn'
  | 'signedIn'
  | 'createAccount'
  | 'pin'
  | 'pinDone'
  | 'enable'
  | 'enableHome'
  | 'lookUp'
  | 'lookUpHome'

const ONBOARDING_STEP_TITLES: Record<OnboardingStepId, OnboardingTitleKey> = {
  install: 'install',
  'sign-in': 'signIn',
  pin: 'pin',
  enable: 'enable',
  'look-up': 'lookUp',
}

// Home has no toolbar step to point at and no article on the page; its
// steps say what happens on /welcome, where the card's button leads.
const HOME_STEP_TITLES: Partial<Record<OnboardingStepId, OnboardingTitleKey>> =
  {
    enable: 'enableHome',
    'look-up': 'lookUpHome',
  }

// The finished view's status list (#873) states what is in place.
const CHECK_DONE_TITLES: Partial<Record<OnboardingStepId, OnboardingTitleKey>> =
  {
    pin: 'pinDone',
    'sign-in': 'signedIn',
  }

const stepTitle = (
  id: OnboardingStepId,
  view: OnboardingView,
  status: OnboardingStepStatus
): OnboardingTitleKey =>
  (view === 'home' ? HOME_STEP_TITLES[id] : undefined) ??
  (view === 'check' && status === 'done' ? CHECK_DONE_TITLES[id] : undefined) ??
  ONBOARDING_STEP_TITLES[id]

const stepStatus = (done: boolean, skipped = false): OnboardingStepStatus =>
  done ? 'done' : skipped ? 'skipped' : 'todo'

// Decision 3: finished once step 3's two items are ticked. A user who
// ignores the pin step still finishes.
export function onboardingComplete(
  state: Pick<OnboardingState, 'learningEnabled' | 'hasLookedUp'>
): boolean {
  return state.learningEnabled && state.hasLookedUp
}

// Decision 2: /welcome asks the extension for its status only while a step
// still waits on it: installation, pinning, or the enable step's shortcut.
export function extensionStatusSettled(
  status: { installed: boolean; isOnToolbar: boolean },
  watchToolbar: boolean,
  watchShortcut = false
): boolean {
  return (
    !watchShortcut && status.installed && (status.isOnToolbar || !watchToolbar)
  )
}

export type OnboardingView =
  /** /welcome, signed in: every step. */
  | 'full'
  /** /welcome, signed out: every step, with upcoming steps collapsed. */
  | 'signed-out'
  /** Home's checklist (Decision 6): behind sign-in, and the pin is left to
   * /welcome, the only page that asks the extension about it. */
  | 'home'
  /** /welcome once finished (#873): whether the extension still works. */
  | 'check'

const VIEW_STEPS: Record<OnboardingView, ReadonlySet<OnboardingStepId>> = {
  full: new Set(['install', 'pin', 'enable', 'look-up', 'sign-in']),
  'signed-out': new Set(['install', 'pin', 'enable', 'look-up', 'sign-in']),
  home: new Set(['install', 'enable', 'look-up']),
  check: new Set(['install', 'pin', 'sign-in']),
}

export function onboardingSteps(
  state: OnboardingState,
  view: OnboardingView = 'full'
): OnboardingProgress {
  const accountFirst =
    view === 'signed-out' &&
    !state.signedIn &&
    state.requiresSignInForLearningMode === true
  const account: [OnboardingStepId, OnboardingStepStatus] = [
    'sign-in',
    stepStatus(state.signedIn),
  ]
  const entries: [OnboardingStepId, OnboardingStepStatus][] = [
    ['pin', stepStatus(state.isOnToolbar, state.pinSkipped)],
    ...(accountFirst ? [account] : []),
    ['enable', stepStatus(state.learningEnabled)],
    ['look-up', stepStatus(state.hasLookedUp)],
    // Last: a visitor tries a lookup before creating an account (ADR-095).
    ...(!accountFirst ? [account] : []),
  ]
  // Welcome keeps the completed install; Home only shows it when missing.
  if (view !== 'home' || !state.installed)
    entries.unshift(['install', stepStatus(state.installed)])

  const steps = entries
    .filter(([id]) => VIEW_STEPS[view].has(id))
    .map(([id, s]) => ({
      id,
      status: s,
      titleKey:
        id === 'install' && s === 'done'
          ? ('installDone' as const)
          : id === 'sign-in' && s !== 'done' && !accountFirst
            ? ('createAccount' as const)
            : stepTitle(id, view, s),
    }))
  const current = steps.find((step) => step.status === 'todo')?.id ?? null
  return { steps, current, complete: onboardingComplete(state) }
}

// Home shows the checklist only to a signed-in user with no reading yet, so
// everything but the install is still to do.
export function homeChecklistSteps(installed: boolean): OnboardingStep[] {
  return onboardingSteps(
    {
      installed,
      signedIn: true,
      isOnToolbar: false,
      pinSkipped: false,
      learningEnabled: false,
      hasLookedUp: false,
    },
    'home'
  ).steps
}

export type WelcomeLanding =
  /** Still waiting on sign-in state or the user's history. */
  | 'loading'
  /** Signed out: the full setup list, starting with install or sign in. */
  | 'sign-in'
  | 'steps'
  | 'done'

export type WelcomePanel =
  /** One column: nothing beside the steps. */
  | 'none'
  /** Two columns, right one empty until the extension first answers. */
  | 'pending'
  | 'install-walkthrough'
  | 'sample-article'
  | 'word-lookup-illustration'

// What sits beside the steps on /welcome (#1101). Without the extension the
// article cannot work, so everyone who still has to install sees how to.
// `installed` is the last answer seen on this visit, undefined before any.
export function welcomePanel(input: {
  signedIn: boolean | undefined
  landing: WelcomeLanding
  fromInstall: boolean
  installed: boolean | undefined
}): WelcomePanel {
  const { signedIn, landing } = input
  // Wait for authentication on an install arrival before showing the guide.
  if (input.fromInstall && landing === 'loading') return 'none'
  // The article waits for the account history (#846).
  if (signedIn === true && landing === 'loading') return 'none'
  if (input.installed === undefined) return 'pending'
  if (!input.installed) return 'install-walkthrough'
  // Confirmed visitors get the real article too (ADR-095); only a direct visit
  // whose sign-in is still unresolved keeps the illustration.
  return signedIn === undefined ? 'word-lookup-illustration' : 'sample-article'
}

// ADR-157: Home suppresses automatic onboarding after a skip, while an
// explicit Welcome visit resumes unfinished steps.
export function welcomeLanding(input: {
  signedIn: boolean | undefined
  fromInstall: boolean
  fromHome?: boolean
  onboardingCompleted: boolean | undefined
  onboardingOutcome?: string
  hasLookedUp: boolean | undefined
}): WelcomeLanding {
  if (input.signedIn === undefined) return 'loading'
  if (!input.signedIn) return 'sign-in'
  if (input.hasLookedUp === undefined) return 'loading'
  const outcome = input.onboardingOutcome
  const explicit = outcome === 'completed' || outcome === 'skipped'
  if (!explicit && input.onboardingCompleted === undefined) return 'loading'
  if (outcome === 'completed' || input.hasLookedUp) return 'done'
  if (input.fromHome && (outcome === 'skipped' || input.onboardingCompleted))
    return 'done'
  return 'steps'
}
