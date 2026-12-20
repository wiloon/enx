import { ENABLE_OK } from '../enableOutcome'
import { createLearningModeOwner } from '../learningModeOwner'

it.each(['ordinary', 'selected'])(
  'stops the %s target before authorizing its successor',
  async first => {
    const owner = createLearningModeOwner()
    const events: string[] = []
    const target = (name: string) => ({
      start: async () => {
        events.push(`start ${name}`)
        return ENABLE_OK
      },
      stop: () => {
        events.push(`stop ${name}`)
      },
    })
    const other = first === 'ordinary' ? 'selected' : 'ordinary'
    const old = owner.authorize()
    await owner.start(old, target(first))
    const current = owner.authorize()
    expect(owner.isCurrent(old)).toBe(false)
    await owner.start(old, target(first))
    await owner.start(current, target(other))
    expect(events).toEqual([
      `start ${first}`,
      `stop ${first}`,
      `start ${other}`,
    ])
  }
)
