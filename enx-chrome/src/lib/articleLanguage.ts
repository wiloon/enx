// The same Han-to-Latin count feeds the article gate (ADR-144) and the
// block and sentence decisions for automatic reading aids (ADR-152).

const HAN_CHAR = /\p{Script=Han}/gu
const ENGLISH_WORD = /\p{Script=Latin}+/gu

export function countHanChars(text: string): number {
  return text.match(HAN_CHAR)?.length ?? 0
}

/** English words: runs of Latin letters. */
export function countEnglishWords(text: string): number {
  return text.match(ENGLISH_WORD)?.length ?? 0
}

/** True when `text` holds more Han characters than English words. */
export function isChineseText(text: string): boolean {
  return countHanChars(text) > countEnglishWords(text)
}

const BLOCK_TAGS = new Set([
  'P',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'DIV',
  'BLOCKQUOTE',
  'TD',
  'TH',
  'PRE',
  'SECTION',
  'ARTICLE',
])
const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT'])

const ELEMENT_NODE = 1
const TEXT_NODE = 3

const isBlockTag = (el: Element): boolean =>
  BLOCK_TAGS.has(el.tagName.toUpperCase())

function walkCountingText<R extends Node>(
  root: R,
  isBlock: (element: Element) => boolean,
  visit: (owner: R | Element, text: string) => void
): void {
  const walk = (node: Node, owner: R | Element) => {
    if (node.nodeType === TEXT_NODE) {
      if (node.textContent) visit(owner, node.textContent)
      return
    }
    if (node.nodeType !== ELEMENT_NODE) return
    const element = node as Element
    const tag = element.tagName.toUpperCase()
    if (SKIPPED_TAGS.has(tag)) return
    if (tag === 'BR') {
      visit(owner, ' ')
      return
    }
    if (node !== root && isBlock(element)) {
      owner = element
      // An empty nested block still separates the parent's text runs.
      visit(owner, '')
    }
    node.childNodes.forEach(child => walk(child, owner))
  }
  walk(root, root)
}

/**
 * The text the language rule counts: every non-empty text node under the
 * roots (including whitespace and Han-only nodes, excluding script/style/
 * noscript). Inline fragments share a run, so `<b>Hel</b>lo` is one word.
 * Block and line breaks separate the runs.
 */
export function countingText(roots: readonly Node[]): string {
  const parts: string[] = []
  for (const root of roots) {
    let block: Node | null = null
    walkCountingText(root, isBlockTag, (owner, text) => {
      if (!text) return
      if (owner !== block) parts.push(' ')
      block = owner
      parts.push(text)
    })
  }
  return parts.join('')
}

/** Language input by rendered block, including text ineligible for lookup. */
export function countingTextByBlock(
  root: Element,
  isBlock: (element: Element) => boolean
): Map<Element, string> {
  const texts = new Map<Element, string>()
  let previous: Element | null = null
  walkCountingText(root, isBlock, (owner, text) => {
    const existing = texts.get(owner) ?? ''
    const boundary = existing && previous !== owner ? ' ' : ''
    if (text) texts.set(owner, existing + boundary + text)
    previous = owner
  })
  return texts
}
