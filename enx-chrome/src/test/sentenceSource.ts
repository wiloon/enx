import type { PendingSentenceContext } from '@/types'

export const sentenceSource = (
  sentence: string,
  offset = 10
): NonNullable<PendingSentenceContext['source']> => ({
  bookKey: 'https://example.com/book',
  owner: 'user-a',
  anchor: {
    sentence,
    before: 'Before. ',
    after: ' After.',
    offset,
    articleLength: 200,
    sourceUrl: 'https://example.com/book/chapter',
    title: 'Chapter',
    occurredAt: 1000,
  },
  tabId: 7,
  frameId: 2,
  documentId: 'document-a',
})
