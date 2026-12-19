import { readArticleText } from '@/lib/articleText'
import {
  captureSentenceHighlight,
  restoreSentenceHighlight,
} from '@/lib/sentenceHighlightRestoration'

const fixture = () => {
  const root = document.createElement('article')
  root.innerHTML = '<p>go go now. go go now. Next.</p>'
  const article = () => readArticleText([root])
  const sentence = article().rangeOf(11, 21)!
  const word = article().rangeOf(14, 16)!
  return { root, article, sentence, word }
}

it('restores the second sentence and its second word across repeated node refreshes', () => {
  const { root, article, sentence, word } = fixture()
  const session = {}
  const saved = captureSentenceHighlight(article(), session, sentence, word)!
  expect(saved.sentence).toEqual({ start: 11, end: 21, text: 'go go now.' })
  expect(saved.word).toEqual({ start: 14, end: 16, text: 'go' })
  expect(restoreSentenceHighlight(article(), session, saved)).toBe(saved.live)
  for (let i = 0; i < 2; i++) {
    root.innerHTML =
      '<p>go go now. go <span>go</span> now.<span> Next.</span></p>'
    const restored = restoreSentenceHighlight(article(), session, saved)!
    expect(restored.sentence.toString()).toBe('go go now.')
    expect(restored.word?.toString()).toBe('go')
    expect(restored.word?.startContainer).toBe(
      root.querySelector('span')!.firstChild
    )
    saved.live = restored
  }
})

it.each([
  '<p>go go now. go go now. Next.</p>',
  '<p>go go now. go <b>go</b> now.<span> Next.</span></p>',
])('captures exclusive ends before separators in %s', html => {
  const { root, article } = fixture()
  root.innerHTML = html
  const session = {}
  const sentence = article().rangeOf(11, 21)!
  const word = article().rangeOf(14, 16)!
  const saved = captureSentenceHighlight(article(), session, sentence, word)!
  expect(saved.sentence.end).toBe(21)
  expect(saved.word?.end).toBe(16)
  root.textContent = 'go go now. go go now. Next.'
  const restored = restoreSentenceHighlight(article(), session, saved)!
  expect(restored.sentence.toString()).toBe('go go now.')
  expect(restored.word?.toString()).toBe('go')
})

it('rejects a removed occurrence even when the same sentence remains', () => {
  const { root, article } = fixture()
  const session = {}
  const sentence = article().rangeOf(0, 10)!
  const saved = captureSentenceHighlight(article(), session, sentence)!
  root.textContent = 'go go now. Next.'
  expect(restoreSentenceHighlight(article(), session, saved)).toBeNull()
})

it('rejects a stale session and mismatching saved slices', () => {
  const { article, sentence, word } = fixture()
  const session = {}
  const saved = captureSentenceHighlight(article(), session, sentence, word)!
  expect(restoreSentenceHighlight(article(), {}, saved)).toBeNull()
  saved.word!.text = 'no'
  expect(restoreSentenceHighlight(article(), session, saved)).toBeNull()
})

it('restores a sentence-only highlight without introducing a clicked word', () => {
  const { root, article, sentence } = fixture()
  const session = {}
  const saved = captureSentenceHighlight(article(), session, sentence)!
  root.innerHTML = '<p>go go now. <span>go go now.</span> Next.</p>'
  const restored = restoreSentenceHighlight(article(), session, saved)!
  expect(restored.sentence.toString()).toBe('go go now.')
  expect(restored.word).toBeUndefined()
})
