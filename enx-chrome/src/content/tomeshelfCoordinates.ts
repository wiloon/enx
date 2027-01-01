import { isTomeshelfGenerator } from '@/lib/siteAdapters'

// getRandomValues is also available on self-hosted readers served over HTTP.
export const tomeshelfRequestId = () => crypto.getRandomValues(new Uint32Array(4)).join('-')

export function tomeshelfArticle(doc: Document) {
  const article = doc.getElementById('tomeshelf-content')
  return article?.localName === 'article' && isTomeshelfGenerator(doc)
    ? article
    : undefined
}

export function tomeshelfPoint(article: Element, node: Node, index: number, includeEnd = true) {
  const element = (node instanceof Element ? node : node.parentElement)
    ?.closest('[data-tomeshelf-block]')
  if (!element || element === article || !article.contains(element)) return null
  const block = Number(element.getAttribute('data-tomeshelf-block'))
  if (!Number.isSafeInteger(block) || block <= 0) return null
  const prefix = article.ownerDocument.createRange()
  prefix.selectNodeContents(element)
  prefix.setEnd(node, index)
  const offset = prefix.toString().length
  return includeEnd || offset < (element.textContent?.length ?? 0) ? { block, offset } : null
}
