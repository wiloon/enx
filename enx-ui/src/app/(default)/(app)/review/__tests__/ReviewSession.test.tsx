import { act, fireEvent, screen } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/intl'
import { apiService } from '@/services/api'
import type { ReviewAnswer, ReviewSession as Session } from '@/lib/review'
import ReviewSession from '../ReviewSession'

jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({ subject: 'user' }),
}))
jest.mock('@/services/api', () => ({
  apiService: { getReviewSession: jest.fn(), answerReview: jest.fn() },
}))

const load = jest.mocked(apiService.getReviewSession)
const answer = jest.mocked(apiService.answerReview)
const card = {
  wordId: 'w1',
  english: 'harbor',
  chinese: '港口',
  pronunciation: 'ˈhɑːrbər',
}

const loaded = (data: Partial<Session> = {}) => ({
  success: true,
  data: { cards: [card], ready: 1, ...data },
})
const accepted = (allowance: Partial<ReviewAnswer> = {}) => ({
  success: true,
  data: { wordId: card.wordId, due: '2027-01-02T00:00:00Z', ...allowance },
})
const empty = { cards: [], ready: 0 }

beforeEach(() => jest.resetAllMocks())

async function reveal() {
  fireEvent.click(
    await screen.findByRole('button', { name: 'Show definition for harbor' })
  )
}

it('reveals the card and advances only after the answer is accepted', async () => {
  load.mockResolvedValue(
    loaded({
      ready: 2,
      cards: [card, { ...card, wordId: 'w2', english: 'sail' }],
    })
  )
  const pending =
    Promise.withResolvers<Awaited<ReturnType<typeof apiService.answerReview>>>()
  answer.mockReturnValue(pending.promise)
  renderWithIntl(<ReviewSession />)

  expect(screen.queryByText('港口')).not.toBeInTheDocument()
  await reveal()
  expect(screen.getByText('港口')).toBeVisible()
  const good = screen.getByRole('button', { name: 'Good' })
  fireEvent.click(good)
  fireEvent.click(good)
  expect(answer).toHaveBeenCalledTimes(1)
  expect(answer).toHaveBeenCalledWith('w1', 'good', expect.any(AbortSignal))
  expect(screen.getByText('1 / 2')).toBeVisible()

  await act(async () => pending.resolve(accepted()))
  expect(
    screen.getByRole('button', { name: 'Show definition for sail' })
  ).toBeVisible()
  expect(screen.getByText('2 / 2')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Good' })).not.toBeInTheDocument()
})

it.each([0, 4])(
  'shows the daily limit after the last free answer and on return (ready=%s)',
  async (ready) => {
    const allowance = { dailyLimit: 3, remaining: 0 }
    load.mockResolvedValueOnce(loaded({ dailyLimit: 3, remaining: 1 }))
    load.mockResolvedValue(loaded({ cards: [], ready, ...allowance }))
    answer.mockResolvedValue(accepted(allowance))
    const { unmount } = renderWithIntl(<ReviewSession />)
    expect(await screen.findByText('1 of 3 reviews left today')).toBeVisible()
    await reveal()
    fireEvent.click(screen.getByRole('button', { name: 'Easy' }))
    const end = "You've finished today's free reviews"
    expect(await screen.findByText(end)).toBeVisible()
    expect(
      screen.getByText('Paid plans include review without a daily limit.')
    ).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'See paid plans' })
    ).toHaveAttribute('href', '/pricing')
    if (ready > 0)
      expect(screen.getByText('4 words are still waiting.')).toBeVisible()
    else expect(screen.queryByText(/still waiting/)).not.toBeInTheDocument()

    unmount()
    renderWithIntl(<ReviewSession />)
    expect(await screen.findByText(end)).toBeVisible()
    expect(load).toHaveBeenCalledTimes(3)
  }
)

it.each([{}, { dailyLimit: 3, remaining: 2 }])(
  'shows the empty state when cards are still allowed (%j)',
  async (allowance) => {
    load.mockResolvedValue(loaded({ ...empty, ...allowance }))
    renderWithIntl(<ReviewSession />)
    expect(await screen.findByText('No words due for review')).toBeVisible()
  }
)

it('retries a failed session load', async () => {
  load.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce(loaded())
  renderWithIntl(<ReviewSession />)
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
  await reveal()
  expect(screen.getByText('港口')).toBeVisible()
})

it.each(['review_daily_limit_reached', 'not_due', 'not_found'])(
  'loads a fresh session after %s',
  async (code) => {
    load.mockResolvedValueOnce(loaded())
    load.mockResolvedValueOnce(loaded(empty))
    answer.mockResolvedValue({ success: false, code })
    renderWithIntl(<ReviewSession />)
    await reveal()
    fireEvent.click(screen.getByRole('button', { name: 'Hard' }))
    expect(await screen.findByText('No words due for review')).toBeVisible()
    expect(load).toHaveBeenCalledTimes(2)
  }
)

it.each(['too_many_requests', undefined])(
  'keeps the card and permits another answer after %s',
  async (code) => {
    load.mockResolvedValue(loaded())
    answer
      .mockResolvedValueOnce({ success: false, code })
      .mockResolvedValueOnce(accepted())
    renderWithIntl(<ReviewSession />)
    await reveal()
    const again = screen.getByRole('button', { name: 'Again' })
    fireEvent.click(again)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save your answer'
    )
    expect(screen.getByText('港口')).toBeVisible()
    expect(screen.getByText('1 / 1')).toBeVisible()
    fireEvent.click(again)
    expect(await screen.findByText('Session complete')).toBeVisible()
    expect(load).toHaveBeenCalledTimes(1)
  }
)

it('shows English explanations in the Chinese UI', async () => {
  const englishCard = {
    ...card,
    chinese: '',
    pronunciation: '',
    pronunciationUS: 'ˈhɑrbər',
    pronunciationUK: 'ˈhɑːbə',
    lemmaNote: 'Usually a noun.',
    senses: [
      {
        pos: 'noun',
        gloss: 'A sheltered port.',
        example: 'The boat entered the harbor.',
      },
    ],
  }
  load.mockResolvedValue(loaded({ cards: [englishCard] }))
  renderWithIntl(<ReviewSession />, 'zh')
  fireEvent.click(
    await screen.findByRole('button', { name: '显示 harbor 的释义' })
  )
  for (const text of [
    'ˈhɑrbər',
    'ˈhɑːbə',
    'Usually a noun.',
    'A sheltered port.',
    'The boat entered the harbor.',
  ]) {
    expect(
      screen.getByText(text, { exact: !text.startsWith('ˈ') })
    ).toBeVisible()
  }
  expect(screen.getByRole('button', { name: '想起来了' })).toBeVisible()
})
