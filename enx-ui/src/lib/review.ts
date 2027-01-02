import type { Sense } from '@/types'

export const REVIEW_RATINGS = ['again', 'hard', 'good', 'easy'] as const
export type ReviewRating = (typeof REVIEW_RATINGS)[number]

export type ReviewCard = {
  wordId: string
  english: string
  chinese: string
  pronunciation: string
  senses?: Sense[]
  lemmaNote?: string
  pronunciationUS?: string
  pronunciationUK?: string
}

type Allowance = { dailyLimit?: number; remaining?: number }
export type ReviewSession = Allowance & { cards: ReviewCard[]; ready: number }
export type ReviewAnswer = Allowance & { wordId: string; due: string }

export function answerOutcome(
  accepted: boolean,
  remaining?: number,
  code?: string
) {
  if (accepted) return remaining === 0 ? 'reload' : 'advance'
  return code === 'review_daily_limit_reached' ||
    code === 'not_due' ||
    code === 'not_found'
    ? 'reload'
    : 'retry'
}
