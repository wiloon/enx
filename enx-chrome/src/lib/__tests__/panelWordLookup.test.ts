import { panelLookupAt } from '@/lib/panelWordLookup'

// A caret just inside `token`, as a plain click leaves it.
const caret = (text: string, token: string): [number, number] => {
  const at = text.indexOf(token) + 1
  return [at, at]
}

describe('panelLookupAt (ADR-103 Decision 4)', () => {
  it.each([
    ['a company owning a subsidiary abroad', 'subsidiary', 'subsidiary'],
    ['使用API接口', 'API', 'API'],
    ['n. 苹果公司的 iPhone 手机', 'iPhone', 'iPhone'],
    ['MP3 player', 'MP3', 'MP3'],
    ['café owner', 'café', 'café'],
  ])('takes the word clicked in %s', (text, token, word) => {
    expect(panelLookupAt(text, ...caret(text, token))?.word).toBe(word)
  })

  it.each([
    ['苹果公司', '果'],
    ['founded in 2020 abroad', '2020'],
    ['第3版', '3'],
  ])('ignores the token clicked in %s', (text, token) => {
    expect(panelLookupAt(text, ...caret(text, token))).toBeNull()
  })

  it('takes a word at its very end, and the one beside Chinese text', () => {
    expect(panelLookupAt('good dog.', 8, 8)?.word).toBe('dog')
    // A click on the left half of "A" puts the caret between 用 and API.
    expect(panelLookupAt('使用API接口', 2, 2)?.word).toBe('API')
  })

  it('ignores a selection of several words', () => {
    expect(panelLookupAt('good dog', 0, 8)).toBeNull()
  })

  it('takes one selected word', () => {
    expect(panelLookupAt('good dog', 5, 8)?.word).toBe('dog')
  })

  it('skips the part-of-speech labels of a definition, not abbreviations in prose', () => {
    const text = 'n. 公司\nvt. 拥有 (see vt. rules)'
    const at = (index: number) =>
      panelLookupAt(text, index, index, { definition: true })?.word

    expect(at(1)).toBeUndefined()
    expect(at(text.indexOf('vt.') + 1)).toBeUndefined()
    expect(at(text.lastIndexOf('vt.') + 1)).toBe('vt')
  })

  it('gives a definition word its own line as context, other text in full', () => {
    const text = 'n. 公司 company\nvt. 拥有 own'
    const at = text.indexOf('own') + 1

    expect(panelLookupAt(text, at, at, { definition: true })?.context).toBe(
      'vt. 拥有 own'
    )
    expect(panelLookupAt(text, at, at)?.context).toBe(text)
  })
})
