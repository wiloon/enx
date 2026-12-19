import { resolveSentenceAnchor } from '@/lib/sentenceLocate'
import type { ReadingAnchor } from '@/lib/readingPositions'

const anchor: ReadingAnchor = {
  sentence: 'Target.',
  before: 'First ',
  after: ' last',
  offset: 6,
  articleLength: 18,
  sourceUrl: 'https://example.com/article',
  title: '',
  occurredAt: 0,
}

function article(text: string) {
  const root = document.createElement('article')
  root.textContent = text
  document.body.replaceChildren(root)
  return root
}

it('selects the unique full contextual match despite offset proximity', () => {
  const root = article('Other Target. last First Target. last')
  expect(resolveSentenceAnchor([root], anchor)?.startOffset).toBe(25)
})

it.each(['Other Target. last', 'First Target. last First Target. last'])(
  'rejects absent or ambiguous context in %s',
  text => {
    expect(resolveSentenceAnchor([article(text)], anchor)).toBeNull()
  }
)

it('requires empty context at the article boundary', () => {
  const boundary = { ...anchor, before: '', after: '' }
  expect(
    resolveSentenceAnchor([article('Target.')], boundary)?.toString()
  ).toBe('Target.')
  expect(resolveSentenceAnchor([article('Target. extra')], boundary)).toBeNull()
  expect(resolveSentenceAnchor([article('extra Target.')], boundary)).toBeNull()
})

it('resolves a replacement text node and rejects detached roots', () => {
  const root = article('First Target. last')
  const replacement = document.createTextNode('First Target. last')
  root.replaceChildren(replacement)
  expect(resolveSentenceAnchor([root], anchor)?.startContainer).toBe(
    replacement
  )
  root.remove()
  expect(resolveSentenceAnchor([root], anchor)).toBeNull()
})

it('rejects a range whose DOM text disagrees with the normalized article', () => {
  const root = article('First ')
  const second = article('Target. last')
  document.body.prepend(root)
  const spanning = { ...anchor, sentence: 'First Target.', before: '' }
  root.textContent = 'First'
  expect(resolveSentenceAnchor([root, second], spanning)).toBeNull()
})
