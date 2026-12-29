import { pinnedSentencesEnabled } from '@/config/pinnedSentences'
import { readingPositionsEnabled } from '@/config/readingPositions'

const FLAGS = [
  'VITE_PINNED_SENTENCES_ENABLED',
  'VITE_READING_POSITIONS_ENABLED',
] as const

afterEach(() => {
  for (const key of FLAGS) delete process.env[key]
})

describe('reading feature build flags', () => {
  it('defaults both flags off and ignores non-true values', () => {
    expect(pinnedSentencesEnabled()).toBe(false)
    expect(readingPositionsEnabled()).toBe(false)

    for (const value of ['', 'false', '1', 'TRUE']) {
      process.env.VITE_PINNED_SENTENCES_ENABLED = value
      process.env.VITE_READING_POSITIONS_ENABLED = value
      expect(pinnedSentencesEnabled()).toBe(false)
      expect(readingPositionsEnabled()).toBe(false)
    }
  })

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    'evaluates independently for pins=%s, positions=%s',
    (pins, positions) => {
      process.env.VITE_PINNED_SENTENCES_ENABLED = String(pins)
      process.env.VITE_READING_POSITIONS_ENABLED = String(positions)
      expect(pinnedSentencesEnabled()).toBe(pins)
      expect(readingPositionsEnabled()).toBe(positions)
    }
  )
})
