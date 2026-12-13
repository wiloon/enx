// Learning mode is for English articles. A Chinese article often carries
// English terms (Kubernetes, API, ...), and highlighting those would turn a
// Chinese read into a vocabulary drill nobody asked for -- so an article with
// more Han characters than English words is skipped as a whole (ADR-144).
// A share, not a fixed count: an English article that quotes a few Chinese
// terms stays in however long it is.

import { nearestAncestor } from '@/lib/paintWindow'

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
export function isChineseArticle(text: string): boolean {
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

/**
 * The text the language rule counts: every non-empty text node under the
 * roots (whitespace-only nodes and Han-only nodes included, script/style/noscript left out). Nodes that
 * share their nearest block ancestor are concatenated, so `<b>Hel</b>lo` is
 * one word; a space goes between blocks and at `<br>`, so adjacent `<p>`s
 * never glue into one run. Feeds only the language rule, never word
 * extraction.
 */
export function countingText(roots: readonly Node[]): string {
  const parts: string[] = []
  let block: Node | null = null
  const walk = (node: Node, root: Node) => {
    if (node.nodeType === TEXT_NODE) {
      const text = node.textContent ?? ''
      if (!text) return
      const owner = nearestAncestor(node, root, isBlockTag)
      if (owner !== block) parts.push(' ')
      block = owner
      parts.push(text)
      return
    }
    if (node.nodeType !== ELEMENT_NODE) return
    const el = node as Element
    if (SKIPPED_TAGS.has(el.tagName.toUpperCase())) return
    if (el.tagName.toUpperCase() === 'BR') block = null
    node.childNodes.forEach(child => walk(child, root))
  }
  for (const root of roots) {
    block = null
    walk(root, root)
  }
  return parts.join('')
}
