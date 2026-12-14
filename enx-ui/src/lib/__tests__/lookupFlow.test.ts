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
    recorded: jest.fn(),
    aiWord: jest.fn<
      Promise<ApiResponse<unknown>>,
      [string, ExplanationLanguage?]
    >(),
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

describe('AI word fallback', () => {
  const miss = (
    CanUse: boolean,
    language: ExplanationLanguage = 'zh-Hans'
  ) => ({
    success: true,
    data: [
      {
        Status: 'not_found',
        ExplanationLanguage: language,
        AIFallback: { CanUse, Auto: true },
      },
    ],
  })
  const aiFound = {
    success: true,
    data: { found: true, word: { Id: 'w-z', English: 'zorb' } },
  }

  it('sends nothing until asked, then sends the shown word and language', async () => {
    const { flow, deps, view } = setup()
    deps.read.mockResolvedValueOnce(miss(true))
    deps.aiWord.mockResolvedValueOnce(aiFound)
    await flow.submit('zorb')
    expect(deps.aiWord).not.toHaveBeenCalled()

    await flow.lookUpWithAi()

    expect(deps.aiWord).toHaveBeenCalledWith('zorb', 'zh-Hans')
    expect(view().ai).toMatchObject({
      kind: 'found',
      word: { English: 'zorb' },
    })
  })

  it('records a found AI word once by its Id and shows the count', async () => {
    const { flow, deps, view } = setup()
    deps.read.mockResolvedValueOnce(miss(true))
    deps.aiWord.mockResolvedValueOnce(aiFound)

    await flow.submit('zorb')
    await flow.lookUpWithAi()

    expect(deps.record).toHaveBeenCalledTimes(1)
    expect(deps.record).toHaveBeenCalledWith('w-z')
    expect(deps.recorded).toHaveBeenCalledTimes(1)
    expect(view().ai).toMatchObject({
      kind: 'found',
      word: { English: 'zorb', LoadCount: 4, Known: true },
    })
  })

  it('records nothing for an AI word without an Id', async () => {
    const { flow, deps, view } = setup()
    deps.read.mockResolvedValueOnce(miss(true))
    deps.aiWord.mockResolvedValueOnce({
      success: true,
      data: { found: true, word: { English: 'zorb' } },
    })

    await flow.submit('zorb')
    await flow.lookUpWithAi()

    expect(deps.record).not.toHaveBeenCalled()
    expect(view().ai).toMatchObject({ kind: 'found' })
  })

  it('records once for a submission when a switch re-read then hits the stored word', async () => {
    const { flow, deps } = setup()
    deps.read
      .mockResolvedValueOnce(miss(true))
      .mockResolvedValueOnce(definition('en'))
    deps.aiWord.mockResolvedValueOnce(aiFound)

    await flow.submit('zorb')
    await flow.lookUpWithAi()
    await flow.switchTo('en')

    expect(deps.record).toHaveBeenCalledTimes(1)
  })

  it('records once when the AI button is used again after a switch miss', async () => {
    const { flow, deps, view } = setup()
    deps.read
      .mockResolvedValueOnce(miss(true))
      .mockResolvedValueOnce(miss(true, 'en'))
    deps.aiWord.mockResolvedValue(aiFound)

    await flow.submit('zorb')
    await flow.lookUpWithAi()
    await flow.switchTo('en')
    await flow.lookUpWithAi()

    expect(deps.record).toHaveBeenCalledTimes(1)
    expect(view().ai).toMatchObject({
      kind: 'found',
      word: { LoadCount: 4, Known: true },
    })
  })

  it('shows a refused recording with the AI word', async () => {
    const { flow, deps, view } = setup()
    deps.read.mockResolvedValueOnce(miss(true))
    deps.aiWord.mockResolvedValueOnce(aiFound)
    deps.record.mockResolvedValueOnce({
      success: false,
      status: 429,
      error: 'Quota used up',
      code: 'lookup_quota_exceeded',
      upgrade: true,
    })

    await flow.submit('zorb')
    await flow.lookUpWithAi()

    expect(view().ai).toMatchObject({
      kind: 'found',
      message: 'Quota used up',
      code: 'lookup_quota_exceeded',
      upgrade: true,
    })
  })

  it('sends the language of a temporary switch', async () => {
    const { flow, deps } = setup()
    deps.read
      .mockResolvedValueOnce(miss(true, 'zh-Hans'))
      .mockResolvedValueOnce(miss(true, 'en'))
    deps.aiWord.mockResolvedValueOnce(aiFound)
    await flow.submit('zorb')
    await flow.switchTo('en')

    await flow.lookUpWithAi()

    expect(deps.aiWord).toHaveBeenCalledWith('zorb', 'en')
  })

  it.each([
    ['without a fallback', { success: true, data: [{ Status: 'not_found' }] }],
    ['with CanUse false', miss(false)],
    ['on a no-answer entry', { success: true, data: [{ Status: 'failed' }] }],
    ['after a failed read', { success: false, error: 'Boom' }],
  ])('sends no request %s', async (_name, response) => {
    const { flow, deps, view } = setup()
    deps.read.mockResolvedValueOnce(response)
    await flow.submit('zorb')

    await flow.lookUpWithAi()

    expect(deps.aiWord).not.toHaveBeenCalled()
    expect(view().ai).toBeUndefined()
  })

  it('sends one request for a double call while pending', async () => {
    const { flow, deps, view } = setup()
    let settle!: (r: ApiResponse<unknown>) => void
    deps.read.mockResolvedValueOnce(miss(true))
    deps.aiWord.mockReturnValueOnce(
      new Promise((resolve) => (settle = resolve))
    )
    await flow.submit('zorb')

    const first = flow.lookUpWithAi()
    expect(view().ai).toEqual({ kind: 'pending' })
    await flow.lookUpWithAi()
    settle({ success: true, data: { found: false } })
    await first

    expect(deps.aiWord).toHaveBeenCalledTimes(1)
    expect(view().ai).toEqual({ kind: 'none' })
  })

  it('resets on a new search and on a language switch, dropping a late answer', async () => {
    const { flow, deps, view } = setup()
    let settle!: (r: ApiResponse<unknown>) => void
    deps.read
      .mockResolvedValueOnce(miss(true))
      .mockResolvedValueOnce(miss(true, 'en'))
      .mockResolvedValueOnce(miss(true))
    deps.aiWord
      .mockReturnValueOnce(new Promise((resolve) => (settle = resolve)))
      .mockResolvedValueOnce({ success: false, status: 502, error: 'Down' })
    await flow.submit('zorb')
    const pending = flow.lookUpWithAi()

    await flow.switchTo('en')
    expect(view().ai).toBeUndefined()
    settle(aiFound)
    await pending
    expect(view().ai).toBeUndefined()

    await flow.lookUpWithAi()
    expect(view().ai).toEqual({ kind: 'unavailable', message: 'Down' })
    await flow.submit('blorp')
    expect(view().ai).toBeUndefined()
  })
})
