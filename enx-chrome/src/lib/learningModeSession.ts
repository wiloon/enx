// One learning-mode session: everything that exists only while learning mode
// is on, released together by dispose(). The content script keeps a reference
// to the active session; disableEnx and standDownOrphan both end it through
// dispose(), so no resource has two teardown paths.
//
// The collaborators (hover-sentence session, initial runner, SPA rebuilder,
// the document, matchMedia) are injected and outlive the session: a session
// starts and stops them, it does not own their construction.

interface EventTargetLike {
  addEventListener(type: string, listener: EventListener): void
  removeEventListener(type: string, listener: EventListener): void
}

export interface DocumentListener {
  type: string
  // Handlers typed for their own event are cast by the caller.
  listener: EventListener
}

export interface LearningModeSessionDeps {
  /** The page document: where the session's listeners attach. */
  document: EventTargetLike
  /** Bound `window.matchMedia`, absent where the browser has none. */
  matchMedia?: (query: string) => EventTargetLike
  /** Re-samples the host-page tone when the colour scheme flips. */
  onColorSchemeChange: () => void
  /** The document listeners learning mode installs (ADR-007, ADR-068). */
  documentListeners: readonly DocumentListener[]
  /** Listeners bound to each article root. */
  rootListeners: readonly DocumentListener[]
  hover: { start(): void; dispose(): void }
  initialRunner: { cancel(): void }
  spaRebuilder: {
    start(navigation: unknown): void
    stop(): void
    makeIsCurrent(): () => boolean
  }
  /** Drops the article blocks and the paint window over them. */
  dropArticleBlocks: () => void
}

export interface LearningModeSession {
  isActive(): boolean
  /** Article roots the session operates on (click lookup is bound to each). */
  readonly articleRoots: readonly Element[]
  /** The site adapter's lookup exclusions for those roots. */
  readonly lookupExclusions: readonly string[]
  /**
   * Installs the colour-scheme and document listeners and, given a
   * navigation, subscribes the SPA rebuilder. Returns the SPA generation
   * check snapshotted before subscribing. Does nothing once disposed.
   */
  attach(navigation?: unknown): (() => boolean) | undefined
  setArticleRoots(
    roots: readonly Element[],
    lookupExclusions: readonly string[]
  ): void
  clearArticleRoots(): void
  /** The in-flight processing guard: one run at a time per session. */
  isProcessing(): boolean
  setProcessing(processing: boolean): void
  /** Marks the session inactive, then releases everything. Idempotent. */
  dispose(): void
}

export function createLearningModeSession(
  deps: LearningModeSessionDeps
): LearningModeSession {
  let active = true
  let attached = false
  let spaStarted = false
  let processing = false
  let roots: readonly Element[] = []
  let exclusions: readonly string[] = []
  let colorScheme: { mql: EventTargetLike; listener: () => void } | null = null

  const stopColorScheme = () => {
    colorScheme?.mql.removeEventListener('change', colorScheme.listener)
    colorScheme = null
  }

  const unbindRoots = () => {
    for (const root of roots) {
      for (const { type, listener } of deps.rootListeners) {
        root.removeEventListener(type, listener)
      }
    }
    roots = []
    exclusions = []
    deps.hover.dispose()
  }

  const attach = (navigation?: unknown) => {
    if (!active || attached) return undefined
    attached = true
    if (deps.matchMedia) {
      const mql = deps.matchMedia('(prefers-color-scheme: dark)')
      mql.addEventListener('change', deps.onColorSchemeChange)
      colorScheme = { mql, listener: deps.onColorSchemeChange }
    }
    for (const { type, listener } of deps.documentListeners) {
      deps.document.addEventListener(type, listener)
    }
    if (navigation === undefined) return undefined
    const isCurrent = deps.spaRebuilder.makeIsCurrent()
    // Marked first: a start that throws midway still needs its stop().
    spaStarted = true
    deps.spaRebuilder.start(navigation)
    return isCurrent
  }

  const setArticleRoots = (
    next: readonly Element[],
    nextExclusions: readonly string[]
  ) => {
    if (!active) return
    unbindRoots()
    roots = next
    exclusions = nextExclusions
    if (roots.length > 0) deps.hover.start()
    for (const root of roots) {
      for (const { type, listener } of deps.rootListeners) {
        root.addEventListener(type, listener)
      }
    }
  }

  const clearArticleRoots = () => {
    if (!active) return
    unbindRoots()
  }

  const dispose = () => {
    if (!active) return
    active = false
    deps.initialRunner.cancel()
    if (spaStarted) deps.spaRebuilder.stop()
    spaStarted = false
    stopColorScheme()
    if (attached) {
      for (const { type, listener } of deps.documentListeners) {
        deps.document.removeEventListener(type, listener)
      }
    }
    attached = false
    unbindRoots()
    deps.dropArticleBlocks()
  }

  return {
    isActive: () => active,
    get articleRoots() {
      return roots
    },
    get lookupExclusions() {
      return exclusions
    },
    attach,
    setArticleRoots,
    clearArticleRoots,
    isProcessing: () => processing,
    setProcessing: value => {
      processing = value
    },
    dispose,
  }
}
