import {
  countEnglishWords,
  countHanChars,
  countingText,
} from '@/lib/articleLanguage'

const root = (html: string): Element => {
  const el = document.createElement('div')
  el.innerHTML = html
  return el
}

describe('countHanChars', () => {
  it('counts Chinese characters and ignores Latin letters, digits and punctuation', () => {
    expect(countHanChars('Kubernetes 1.30 发布了，新功能')).toBe(6)
    expect(countHanChars('An English article, 100% Latin.')).toBe(0)
  })
})

describe('countEnglishWords', () => {
  it('counts runs of Latin letters', () => {
    expect(countEnglishWords("Hello, world 42 don't 你好")).toBe(4)
    expect(countEnglishWords('')).toBe(0)
  })
})

describe('countingText', () => {
  it('keeps inline fragments of one word together', () => {
    expect(countEnglishWords(countingText([root('<p><b>Hel</b>lo</p>')]))).toBe(
      1
    )
  })

  it('separates adjacent blocks', () => {
    const text = countingText([root('<p>one</p><p>two</p><p>three</p>')])
    expect(countEnglishWords(text)).toBe(3)
  })

  it('separates at <br>', () => {
    expect(countEnglishWords(countingText([root('<p>one<br>two</p>')]))).toBe(2)
  })

  it('includes Han-only nodes', () => {
    const text = countingText([root('<p>Hi <b>你好你好</b></p>')])
    expect(countHanChars(text)).toBe(4)
  })

  it('skips script, style and noscript', () => {
    const text = countingText([
      root(
        '<p>one</p><script>var abc</script><style>p{}</style><noscript>x</noscript>'
      ),
    ])
    expect(countEnglishWords(text)).toBe(1)
  })

  it('keeps the space between inline elements', () => {
    const text = countingText([root('<p><b>one</b> <i>two</i> 你好</p>')])
    expect(countEnglishWords(text)).toBe(2)
    expect(countHanChars(text)).toBe(2)
  })

  it('skips an inline SVG stylesheet and script', () => {
    const text = countingText([
      root(
        '<p>one</p><svg><style>a b c d e f</style><script>g h i</script></svg>'
      ),
    ])
    expect(countEnglishWords(text)).toBe(1)
  })

  it('joins several roots with a space', () => {
    const text = countingText([root('<p>one</p>'), root('<p>two</p>')])
    expect(countEnglishWords(text)).toBe(2)
  })
})
