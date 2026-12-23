import {
  homeChecklistSteps,
  onboardingSteps,
  welcomeLanding,
  welcomePanel,
  type OnboardingState,
  type WelcomeLanding,
} from '../onboarding'

describe('welcomeLanding (ADR-163)', () => {
  const newUser = {
    signedIn: true,
    fromInstall: true,
    onboardingCompleted: false,
    hasLookedUp: false,
  }

  it('shows only sign-in to a signed-out visitor', () => {
    expect(welcomeLanding({ ...newUser, signedIn: false })).toBe('sign-in')
  })

  it('walks a new signed-in user through the steps', () => {
    expect(welcomeLanding(newUser)).toBe('steps')
  })

  describe.each([true, false])('fromInstall=%s', (fromInstall) => {
    it('shows confirmation to a returning account', () => {
      expect(
        welcomeLanding({ ...newUser, fromInstall, hasLookedUp: true })
      ).toBe('done')
    })

    it.each([
      ['skipped', false, 'steps', 'done'],
      ['completed', false, 'done', 'done'],
      ['unset', true, 'steps', 'done'],
      [undefined, true, 'steps', 'done'],
      ['unset', false, 'steps', 'steps'],
    ] as const)(
      'resolves %s with legacy %s for Welcome and Home',
      (outcome, legacy, welcome, home) => {
        const input = {
          ...newUser,
          fromInstall,
          onboardingCompleted: legacy,
          onboardingOutcome: outcome,
        }
        expect(welcomeLanding(input)).toBe(welcome)
        expect(welcomeLanding({ ...input, fromHome: true })).toBe(home)
      }
    )
  })

  it('waits while sign-in state or history is unknown', () => {
    expect(welcomeLanding({ ...newUser, signedIn: undefined })).toBe('loading')
    expect(welcomeLanding({ ...newUser, hasLookedUp: undefined })).toBe(
      'loading'
    )
  })
})

const fresh: OnboardingState = {
  installed: false,
  signedIn: false,
  isOnToolbar: false,
  pinSkipped: false,
  learningEnabled: false,
  hasLookedUp: false,
}

const statuses = (state: OnboardingState) =>
  Object.fromEntries(
    onboardingSteps(state).steps.map((step) => [step.id, step.status])
  )

describe('onboardingSteps (ADR-047 Decision 2)', () => {
  it.each([false, true])(
    'orders returning visitor account before sampling (pin skipped: %s)',
    (pinSkipped) => {
      const progress = onboardingSteps(
        {
          ...fresh,
          installed: true,
          pinSkipped,
          requiresSignInForLearningMode: true,
        },
        'signed-out'
      )
      expect(progress.steps.map((s) => s.id)).toEqual([
        'install',
        'pin',
        'sign-in',
        'enable',
        'look-up',
      ])
      expect(progress.current).toBe(pinSkipped ? 'sign-in' : 'pin')
      expect(progress.steps[2].titleKey).toBe('signIn')
    }
  )

  it('starts with installing when the extension is missing', () => {
    const progress = onboardingSteps(fresh)
    expect(progress.steps.map((s) => s.id)).toEqual([
      'install',
      'pin',
      'enable',
      'look-up',
      'sign-in',
    ])
    expect(progress.current).toBe('install')
    expect(progress.complete).toBe(false)
  })

  it.each(['full', 'signed-out'] as const)(
    'offers installation when missing on %s welcome',
    (view) => {
      expect(onboardingSteps(fresh, view).steps[0]).toEqual({
        id: 'install',
        status: 'todo',
        titleKey: 'install',
      })
    }
  )

  it.each(['full', 'signed-out'] as const)(
    'keeps installation done on %s welcome',
    (view) => {
      const progress = onboardingSteps({ ...fresh, installed: true }, view)
      expect(progress.steps[0]).toEqual({
        id: 'install',
        status: 'done',
        titleKey: 'installDone',
      })
      expect(progress.current).toBe('pin')
    }
  )

  it.each(['full', 'signed-out'] as const)(
    'advances to turning Catglish on when Pin is done or skipped in %s',
    (view) => {
      for (const pinState of [{ isOnToolbar: true }, { pinSkipped: true }]) {
        expect(
          onboardingSteps({ ...fresh, installed: true, ...pinState }, view)
            .current
        ).toBe('enable')
      }
    }
  )

  it('ticks steps from real state, in any order', () => {
    // Pinned before signing in (or pinned by Chrome itself).
    expect(statuses({ ...fresh, installed: true, isOnToolbar: true })).toEqual({
      install: 'done',
      'sign-in': 'todo',
      pin: 'done',
      enable: 'todo',
      'look-up': 'todo',
    })
    expect(
      onboardingSteps({ ...fresh, installed: true, isOnToolbar: true }).current
    ).toBe('enable')
  })

  it('makes the account step current once install, pin and both try items are done', () => {
    const state = {
      ...fresh,
      installed: true,
      isOnToolbar: true,
      learningEnabled: true,
      hasLookedUp: true,
    }
    expect(onboardingSteps(state, 'signed-out').current).toBe('sign-in')
    expect(
      onboardingSteps({ ...state, learningEnabled: false }, 'signed-out')
        .current
    ).toBe('enable')
  })

  it('moves past a skipped pin step without ticking it', () => {
    const state = {
      ...fresh,
      installed: true,
      signedIn: true,
      pinSkipped: true,
    }
    expect(statuses(state).pin).toBe('skipped')
    expect(onboardingSteps(state).current).toBe('enable')
  })

  it('asks for a word click once learning mode is on', () => {
    const state = {
      ...fresh,
      installed: true,
      signedIn: true,
      isOnToolbar: true,
      learningEnabled: true,
    }
    expect(onboardingSteps(state).current).toBe('look-up')
  })

  it('is complete when learning mode is on and a word was looked up', () => {
    const progress = onboardingSteps({
      ...fresh,
      installed: true,
      signedIn: true,
      pinSkipped: true,
      learningEnabled: true,
      hasLookedUp: true,
    })
    expect(progress.complete).toBe(true)
    expect(progress.current).toBeNull()
  })

  it('is complete without the pin step, which never gates finishing', () => {
    const progress = onboardingSteps({
      ...fresh,
      installed: true,
      signedIn: true,
      learningEnabled: true,
      hasLookedUp: true,
    })
    expect(progress.complete).toBe(true)
    expect(progress.current).toBe('pin')
  })

  it('is not complete while signed out, whatever else is ticked', () => {
    const progress = onboardingSteps({
      ...fresh,
      installed: true,
      isOnToolbar: true,
      learningEnabled: true,
    })
    expect(progress.complete).toBe(false)
    expect(progress.current).toBe('look-up')
  })
})

describe('the steps each screen shows', () => {
  const ids = (steps: { id: string }[]) => steps.map((s) => s.id)

  it('shows all five steps to a signed-out visitor in either installation state', () => {
    expect(ids(onboardingSteps(fresh, 'signed-out').steps)).toEqual([
      'install',
      'pin',
      'enable',
      'look-up',
      'sign-in',
    ])
    expect(
      ids(onboardingSteps({ ...fresh, installed: true }, 'signed-out').steps)
    ).toEqual(['install', 'pin', 'enable', 'look-up', 'sign-in'])
  })

  it('leaves sign-in and pinning off the Home checklist (Decision 6)', () => {
    expect(ids(homeChecklistSteps(false))).toEqual([
      'install',
      'enable',
      'look-up',
    ])
    expect(ids(homeChecklistSteps(true))).toEqual(['enable', 'look-up'])
    expect(homeChecklistSteps(true).every((s) => s.status === 'todo')).toBe(
      true
    )
  })
})

describe('step titles per screen (Decision 6)', () => {
  const titles = (steps: { id: string; titleKey: string }[]) =>
    Object.fromEntries(steps.map((s) => [s.id, s.titleKey]))

  it('words the Home steps without a toolbar or an article on the page', () => {
    expect(titles(homeChecklistSteps(false))).toEqual({
      install: 'install',
      enable: 'enableHome',
      'look-up': 'lookUpHome',
    })
  })

  it('titles the finished view by what is in place', () => {
    const state = {
      ...fresh,
      installed: true,
      signedIn: true,
      isOnToolbar: true,
    }
    expect(titles(onboardingSteps(state, 'check').steps)).toEqual({
      install: 'installDone',
      pin: 'pinDone',
      'sign-in': 'signedIn',
    })
  })

  it('uses a short enable title and the article on /welcome', () => {
    const full = titles(
      onboardingSteps({ ...fresh, installed: true, signedIn: true }, 'full')
        .steps
    )
    expect(full.enable).toBe('enable')
    expect(full['look-up']).toBe('lookUp')
  })

  it('asks a signed-out visitor to create a free account', () => {
    const state = { ...fresh, installed: true, isOnToolbar: true }
    for (const view of ['full', 'signed-out'] as const) {
      expect(titles(onboardingSteps(state, view).steps)['sign-in']).toBe(
        'createAccount'
      )
    }
  })

  it('keeps the done sign-in step titled Sign in', () => {
    const state = { ...fresh, installed: true, signedIn: true }
    for (const view of ['full', 'signed-out'] as const) {
      expect(titles(onboardingSteps(state, view).steps)['sign-in']).toBe(
        'signIn'
      )
    }
  })
})

describe('welcomePanel (#1101)', () => {
  const base = {
    signedIn: true as boolean | undefined,
    landing: 'steps' as WelcomeLanding,
    fromInstall: false,
    installed: true as boolean | undefined,
  }

  it('shows nothing while an install arrival is still loading', () => {
    expect(
      welcomePanel({ ...base, fromInstall: true, landing: 'loading' })
    ).toBe('none')
  })

  it('shows nothing while a signed-in user’s account history loads', () => {
    expect(
      welcomePanel({ ...base, landing: 'loading', installed: false })
    ).toBe('none')
  })

  it('holds the column empty until the extension first answers', () => {
    expect(welcomePanel({ ...base, installed: undefined })).toBe('pending')
    expect(
      welcomePanel({
        ...base,
        signedIn: false,
        landing: 'sign-in',
        installed: undefined,
      })
    ).toBe('pending')
  })

  it.each([
    ['a signed-in user on the steps', { landing: 'steps', signedIn: true }],
    [
      'a signed-in user on the finished view',
      { landing: 'done', signedIn: true },
    ],
    ['a visitor', { landing: 'sign-in', signedIn: false }],
    [
      'a visitor whose sign-in is unresolved',
      { landing: 'loading', signedIn: undefined },
    ],
  ] as const)(
    'shows the install walkthrough to %s without the extension',
    (_, state) => {
      expect(welcomePanel({ ...base, ...state, installed: false })).toBe(
        'install-walkthrough'
      )
    }
  )

  it('shows the sample article to a signed-in user with the extension', () => {
    expect(welcomePanel(base)).toBe('sample-article')
    expect(welcomePanel({ ...base, landing: 'done' })).toBe('sample-article')
  })

  it('shows the sample article to a confirmed visitor with the extension', () => {
    expect(welcomePanel({ ...base, signedIn: false, landing: 'sign-in' })).toBe(
      'sample-article'
    )
  })

  it('shows the word-lookup illustration while sign-in is unresolved on a direct visit', () => {
    expect(
      welcomePanel({ ...base, signedIn: undefined, landing: 'loading' })
    ).toBe('word-lookup-illustration')
  })
})
