import { externalDictionaryUrl } from '../externalDictionary'

const SEARCH = 'https://dictionary.cambridge.org/search/direct/?datasetsearch='
const CHINESE_SEARCH = `${SEARCH}english-chinese-simplified&q=`

describe('externalDictionaryUrl', () => {
  it('searches Cambridge English–Chinese (Simplified) for a single word', () => {
    expect(externalDictionaryUrl('resilient')).toBe(`${CHINESE_SEARCH}resilient`)
  })

  it.each([
    ['en', 'english'],
    ['zh-Hans', 'english-chinese-simplified'],
  ] as const)('encodes lookup terms for %s', (language, dataset) => {
    const search = `${SEARCH}${dataset}&q=`
    expect(externalDictionaryUrl('give up', language)).toBe(`${search}give%20up`)
    expect(externalDictionaryUrl('rock & roll', language)).toBe(
      `${search}rock%20%26%20roll`
    )
    expect(externalDictionaryUrl('café?', language)).toBe(`${search}caf%C3%A9%3F`)
  })

  it('keeps the word as given and lets the search handle capitals', () => {
    expect(externalDictionaryUrl('Apple')).toBe(`${CHINESE_SEARCH}Apple`)
  })
})
