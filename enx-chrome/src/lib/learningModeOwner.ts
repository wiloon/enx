import { ENABLE_OK, type EnableOutcome } from './enableOutcome'

export interface LearningModeTarget {
  start: () => Promise<EnableOutcome>
  stop: (options?: { keepPopover?: boolean }) => void
}

// One owner for the document lifetime. Authorization can span asynchronous
// eligibility or picker work; starting never grants itself authorization.
export function createLearningModeOwner() {
  let generation = 0
  let active: LearningModeTarget | undefined
  const isCurrent = (token: number) => token === generation
  const canStart = (token: number) => isCurrent(token) && !active
  const release = (token: number, options?: { keepPopover?: boolean }) => {
    if (!isCurrent(token)) return
    const previous = active
    active = undefined
    previous?.stop(options)
  }
  const authorize = (options?: { keepPopover?: boolean }) => {
    const token = ++generation
    release(token, options)
    return token
  }
  return {
    authorize,
    isCurrent,
    generation: () => generation,
    canStart,
    release,
    start(token: number, target: LearningModeTarget): Promise<EnableOutcome> {
      if (!canStart(token)) return Promise.resolve(ENABLE_OK)
      active = target
      return target.start()
    },
  }
}
