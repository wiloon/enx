import { createLookupFlow, initialLookupView } from '../lookupFlow'
import type { LookupView } from '../lookupFlow'
import type { ApiResponse, ExplanationLanguage } from '@/types'

const definition = (language: ExplanationLanguage): ApiResponse<unknown> => ({
  success: true,
  data: [{ Status: 'found', Id: 'w-run', ExplanationLanguage: language }],
})

function setup() {
  let view: LookupView = initialLookupView
  const deps = {
    read: jest.fn<
      Promise<ApiResponse<unknown>>,
      [string, ExplanationLanguage?]
    >(),
    record: jest.fn().mockResolvedValue({
      success: true,
      data: { queryCount: 4, known: true },
    }),
    remove: jest.fn(),
    recorded: jest.fn(),
  }
  const flow = createLookupFlow(deps, (next) => (view = next))
  const word = () =>
    view.answer?.kind === 'result' ? view.answer.word : undefined
  return { flow, deps, word, view: () => view }
}

it('keeps the recorded count and known state across language reads, a failed one included', async () => {
  const { flow, deps, word, view } = setup()
  deps.read
    .mockResolvedValueOnce(definition('en'))
    .mockResolvedValueOnce(definition('zh-Hans'))
    .mockResolvedValueOnce({ success: false, status: 500, error: 'Boom' })
    .mockResolvedValueOnce(definition('en'))
  await flow.submit('run')

  await flow.switchTo('zh-Hans')
  expect(word()).toMatchObject({
    ExplanationLanguage: 'zh-Hans',
    LoadCount: 4,
    Known: true,
  })
  await flow.switchTo('en')
  expect(view()).toMatchObject({
    answer: undefined,
    language: undefined,
    switchShown: true,
    error: { error: 'Boom' },
  })
  await flow.switchTo('en')

  expect(word()).toMatchObject({
    ExplanationLanguage: 'en',
    LoadCount: 4,
    Known: true,
  })
  expect(deps.record).toHaveBeenCalledTimes(1)
  expect(deps.recorded).toHaveBeenCalledTimes(1)
})

it('refreshes after a recording that finishes for a replaced search, without showing it', async () => {
  const { flow, deps, word } = setup()
  let settle!: (r: unknown) => void
  deps.read
    .mockResolvedValueOnce(definition('en'))
    .mockResolvedValueOnce({ success: false, error: 'Boom' })
  deps.record.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)))
  const first = flow.submit('run')
  await Promise.resolve()
  await flow.submit('walk')

  settle({ success: true, data: { queryCount: 9, known: false } })
  await first

  expect(word()).toBeUndefined()
  expect(deps.recorded).toHaveBeenCalledTimes(1)
})

it('leaves a search submitted during Clear on screen when Clear finishes', async () => {
  const { flow, deps, view } = setup()
  let removed!: () => void
  deps.read.mockResolvedValue(definition('en'))
  deps.remove.mockReturnValueOnce(new Promise<void>((r) => (removed = r)))
  await flow.submit('run')
  const cleared = flow.clear()
  await flow.submit('walk')

  removed()

  expect(await cleared).toBe(false)
  expect(view()).toMatchObject({
    word: 'walk',
    switchShown: true,
    clearing: false,
    answer: { kind: 'result' },
  })
})
