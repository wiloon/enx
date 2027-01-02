jest.mock('@/lib/auth/selectWorkerAuth', () =>
  jest.requireActual('@/test/fakeWorkerAuth')
)

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { backgroundMessageDispatcher } from '@/background/background'
import { BACKGROUND_MESSAGE_NAMES } from '@/lib/messageContract'

// Until every background message is in the typed dispatcher (#1278), nothing but
// this test ties the listener's remaining switch to the contract: a `case`
// added without a contract entry, or the reverse, fails here.
const handledBy = (file: string): string[] => {
  const source = readFileSync(join(__dirname, '../..', file), 'utf8')
  const start = source.indexOf('chrome.runtime.onMessage.addListener(')
  expect(start).toBeGreaterThan(-1)
  const end = source.indexOf('\n})\n', start)
  expect(end).toBeGreaterThan(start)
  const listener = source.slice(start, end)
  return [...listener.matchAll(/^\s*case '([^']+)':/gm)].map(match => match[1])
}

const sorted = (names: readonly string[]) => [...names].sort()

it('declares every message the background listener handles, and no other', () => {
  const fallback = handledBy('background/background.ts')
  const registered = [...backgroundMessageDispatcher.names]
  const combined = [...registered, ...fallback]
  expect(new Set(combined).size).toBe(combined.length)
  expect(sorted(BACKGROUND_MESSAGE_NAMES)).toEqual(sorted(combined))
})

it('registers the sentence pin actions in the typed background dispatcher', () => {
  expect([...backgroundMessageDispatcher.names]).toEqual(
    expect.arrayContaining([
      'getSentencePinSession',
      'listSentencePinIds',
      'pinSentence',
      'pinnedExcerptResult',
      'pinnedExcerptInvalidated',
    ])
  )
})
