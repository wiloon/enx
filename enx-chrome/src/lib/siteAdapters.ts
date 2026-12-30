// Per-site behavior differences that don't fit getArticleNodes()'s flat
// selector list — the text-length threshold, which matched node is the one
// to process, how volatile the content is, and whether to show the
// completion indicator (ADR-010, ADR-011 Decision 4).
//
// resolveSiteAdapter() returns DEFAULT_ADAPTER for ordinary article sites.
// Only X, the enx-ui Reader, the RSSX Reader, Wikipedia, Standard Ebooks,
// AWS docs, 163 Mail and tomeshelf (ADR-088) need their own adapter.

import { hiddenThroughAncestor } from './elementVisibility'
import { EDITABLE_REGION_SELECTOR } from './selectionLookup'
import type { LookupAreaOptions } from './wordProcessor'

// The subset of a Location the adapters read. Both `window.location` and a
// `URL` (from a Navigation API destination) satisfy it.
export type PageLocation = Pick<Location, 'host' | 'hostname' | 'pathname'> & {
  origin?: string
}

/**
 * The selected build target's own sites (targets.ts `uiOrigins` /
 * `rssxOrigins`), handed in by the content script: this module never reads
 * the build config, so a build recognises only the sites it declares (#231).
 */
export interface SiteOrigins {
  uiOrigins: string[]
  rssxOrigins: string[]
}

export interface FrameSelection {
  iframe: HTMLIFrameElement
  document: Document
}

export interface DiscoverySelection {
  eligible: boolean
  selection: FrameSelection | null
}

export interface SiteAdapter {
  name: string
  /** Used only for explicit popup enable on the top document. */
  resolveSelectedDocument?: () => DiscoverySelection
  /** Host-level match against the page location. */
  matches: (location: PageLocation, origins: SiteOrigins) => boolean
  /**
   * Page-level gate evaluated after `matches` succeeds. Returns a user-facing
   * string when this specific page is out of scope (e.g. an X timeline or
   * search page rather than a tweet detail page) — enxRun then aborts and
   * surfaces that message. Returns null when the page is supported. Undefined
   * means every page under the matched host is supported (today's behavior).
   */
  pageSupport?: (location: PageLocation) => string | null
  /** Overrides getArticleNodes()'s built-in selector list when set. */
  contentSelector?: string
  /** Limit every interaction and inferred context to the detected article. */
  exactArticleBounds?: boolean
  /**
   * With a `contentSelector`: a page it misses becomes the whole page
   * (selection lookup only) instead of failing with `no-article-node`.
   * Undefined = the clean-degradation rule (ADR-010).
   */
  wholePageOnMiss?: boolean
  /** Minimum trimmed textContent length for a node to count as content. */
  minTextLength: number
  /**
   * Narrows the selector matches down to the node(s) actually worth
   * processing. Undefined = process every match (today's behavior).
   */
  focusedNodeResolver?: (nodes: Element[]) => Element[]
  /**
   * Selectors whose text is neither looked up nor highlighted, on top of
   * WordProcessor's own exclusions, checked on the article root and its
   * ancestors too. Undefined = none.
   */
  lookupExcludedSelectors?: readonly string[]
  /**
   * How the article content changes after learning mode is on, and so which
   * observers the content script attaches (ADR-011 F section):
   *   'static'    — no lasting observers; re-run only on an explicit enxRun.
   *                 With a readySelector, the initial run still waits for it
   *                 through a temporary observer.
   *   'spa'       — a Navigation API route-change listener re-runs on in-page
   *                 navigation (X switching tweets).
   *   'streaming' — incremental MutationObserver (ADR-010 Phase 3/4, not yet).
   */
  contentVolatility: 'static' | 'spa' | 'streaming'
  /**
   * Matches once the page's content has rendered. Learning mode waits for it
   * (non-empty, then quiet, up to 8 s) before the initial run, through a
   * MutationObserver released when the wait ends or the run is superseded;
   * on 'spa' also after every in-page navigation (ADR-011 Decision 6.2).
   * Undefined = no wait.
   */
  readySelector?: string
  /**
   * Where the delegated click-to-lookup listener binds (ADR-011 Decision 2 /
   * ADR-010 Options F3). Defaults to 'bubble'; 'documentCapture' is a
   * placeholder, not yet implemented.
   */
  clickBinding?: 'bubble' | 'documentCapture'
  /**
   * The book a page belongs to, for reading positions (ADR-081 Decision 4),
   * from the page's full URL. Undefined = the normalized page address.
   * Tomeshelf (ADR-088) also reads the page DOM at call time.
   */
  bookKey?: (href: string) => string
}

/** Optional page DOM / sticky state for adapters that are not host-based. */
export interface ResolveSiteAdapterOptions {
  /** Document (or a fragment) to read page-level signals from (ADR-088). */
  page?: ParentNode
  /** Keep a previously recognised page adapter for this content script. */
  sticky?: 'tomeshelf'
}

/** True when `<meta name="generator">` content starts with `tomeshelf `. */
export function isTomeshelfGenerator(page: ParentNode): boolean {
  const meta = page.querySelector('meta[name="generator"]')
  const content = meta?.getAttribute('content') ?? ''
  return content.startsWith('tomeshelf ')
}

/** Opaque book id from `tomeshelf:book`, or null when missing/empty. */
export function tomeshelfBookId(page: ParentNode): string | null {
  const raw = page
    .querySelector('meta[name="tomeshelf:book"]')
    ?.getAttribute('content')
  return raw && raw.trim() !== '' ? raw : null
}

/** True when tomeshelf itself restores the reading position (ADR-088 Decision 5). */
export function tomeshelfRestoresPosition(page: ParentNode): boolean {
  return (
    page
      .querySelector('meta[name="tomeshelf:restores-position"]')
      ?.getAttribute('content') === 'true'
  )
}

/**
 * Book key from the page origin and tomeshelf book id (ADR-088 Decision 4).
 * A fixed point of savedPageKey; special characters in the id survive.
 */
export function tomeshelfBookKey(href: string, bookId: string): string {
  const origin = new URL(href).origin
  const key = new URL('/', origin)
  key.searchParams.set('enx-tomeshelf-book', bookId)
  return key.toString()
}

// Every whitelisted article site resolves to this.
export const DEFAULT_ADAPTER: SiteAdapter = {
  name: 'default',
  matches: () => true,
  // The minimum for the broad built-in selectors (adr-034 #563).
  minTextLength: 100,
  // Text in interactive widgets and editable regions is left alone like link
  // text (adr-034 #563). Not on the contentSelector adapters: X wraps a
  // quoted tweet in div[role="link"], and its text is clickable.
  lookupExcludedSelectors: [
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="option"]',
    '[role="switch"]',
    '[role="checkbox"]',
    '[role="radio"]',
    EDITABLE_REGION_SELECTOR,
  ],
  contentVolatility: 'static',
}

// --- X (Twitter) -----------------------------------------------------------
// ADR-010 Phase 1: the main tweet body on a tweet-detail page only.

const X_HOST = /(^|\.)(x|twitter)\.com$/
const TWEET_DETAIL_PATH = /^\/[^/]+\/status\/\d+/

// A tweet's body, and the body of an X Article (long-form post). An Article
// lives at the same /<user>/status/<id> URL as a tweet but renders no
// tweetText node at all -- its body is one twitterArticleRichTextView block
// (verified in Chrome, 2026-09-20), inside the same article[tabindex="-1"]
// focus marker a tweet uses.
export const X_TWEET_TEXT_SELECTOR = 'div[data-testid="tweetText"]'
export const X_ARTICLE_BODY_SELECTOR =
  '[data-testid="twitterArticleRichTextView"]'
export const X_CONTENT_SELECTORS = [
  X_TWEET_TEXT_SELECTOR,
  X_ARTICLE_BODY_SELECTOR,
]
export const X_CONTENT_SELECTOR = X_CONTENT_SELECTORS.join(', ')

// adr-010-phase2-dom-readiness.md settled that article[tabindex="-1"] (the
// opened tweet) is the only reliable readiness signal -- never document.title
// or aria-live.
export const X_READY_SELECTOR = X_CONTENT_SELECTORS.map(
  selector => `article[tabindex="-1"] ${selector}`
).join(', ')

// From the div[data-testid="tweetText"] nodes on a tweet-detail page (which
// can also include ancestor tweets, the author's self-thread, and a quoted
// tweet's body), pick the one tweet body the user opened.
//
// The only reliable signal (browser-tested, adr-010-phase2-dom-readiness.md
// §3): the opened tweet's <article> has tabindex="-1", ancestors/replies
// have "0". The earlier font-size and "no self /status/ link" criteria were
// both wrong -- a long main tweet renders smaller than a short reply, and
// the main tweet's article does carry /status/ links (its permalink, and a
// quoted tweet's).
//
// A quoted tweet's body lives in the SAME article[tabindex="-1"] as the main
// body (a role="link" block, not a nested <article>), so the focused article
// can hold >1 tweetText node. The main body is always first in DOM order.
export function pickFocusedTweet(nodes: Element[]): Element[] {
  if (nodes.length <= 1) return nodes

  // The opened tweet's <article> has tabindex="-1". During an SPA tweet
  // switch the outgoing and incoming focused articles briefly coexist
  // (adr-010-phase2-dom-readiness.md §3), so take the last in DOM order.
  const focusedArticles = nodes
    .map(n => n.closest('article'))
    .filter((a): a is HTMLElement => a?.getAttribute('tabindex') === '-1')
  const focusedArticle = focusedArticles[focusedArticles.length - 1]

  if (focusedArticle) {
    // A quoted tweet's body sits in the same focused article as the main body
    // (a role="link" block, not a nested <article>), so there can be >1
    // tweetText node here; the main body is first in DOM order. On an X
    // Article page the article body wins outright: replies below it are
    // tweetText nodes too, but they live in tabindex="0" articles.
    const inFocused = nodes.filter(n => focusedArticle.contains(n))
    const mainBody =
      inFocused.find(n => n.matches(X_ARTICLE_BODY_SELECTOR)) ?? inFocused[0]
    if (mainBody) return [mainBody]
  }

  // No article marked focused (unexpected layout, or X changed the DOM):
  // fall back to the first tweetText in DOM order.
  console.warn(
    `[enx] pickFocusedTweet: no article[tabindex="-1"] among ${nodes.length} ` +
      `candidates; falling back to DOM order`
  )
  return [nodes[0]]
}

const X_ADAPTER: SiteAdapter = {
  name: 'x',
  matches: location => X_HOST.test(location.hostname),
  pageSupport: location =>
    TWEET_DETAIL_PATH.test(location.pathname)
      ? null
      : 'Catglish currently supports only X tweet detail pages. Open a tweet first.',
  contentSelector: X_CONTENT_SELECTOR,
  // A tweet body caps at 280 chars and short tweets fall well under the
  // default 100; >1 still filters out pure-emoji / pure-link empty nodes.
  minTextLength: 1,
  focusedNodeResolver: pickFocusedTweet,
  contentVolatility: 'spa',
  readySelector: X_READY_SELECTOR,
  clickBinding: 'bubble',
}

// --- enx-ui Reader (ADR-019) ---------------------------------------------
// enx-ui's /reader page renders user-pasted plain text into
// #enx-reader-article; the extension treats it like a whitelisted article
// site, but only on the /reader routes and /welcome. The app's other pages (/lookup,
// /rephrase, /billing, ...) load the content script too (the manifest
// whitelists the whole origin) but are not meant to be read here.

// Matched exactly against `host`, so the port counts: dev enx-ui is
// localhost:3000, and other localhost servers (e.g. the E2E fixture pages on
// :8765) are ordinary sites, not the Reader.
function isHostOf(location: PageLocation, origins: string[]): boolean {
  return origins.some(origin => {
    try {
      return new URL(origin).host === location.host
    } catch {
      return false
    }
  })
}

/** True when the page is served by one of this build's enx-ui origins. */
export function isEnxUiHost(
  location: PageLocation,
  uiOrigins: string[]
): boolean {
  return isHostOf(location, uiOrigins)
}

const READER_ADAPTER: SiteAdapter = {
  name: 'reader',
  matches: (location, origins) => isEnxUiHost(location, origins.uiOrigins),
  // /welcome embeds the sample article (ADR-047 Decision 5).
  pageSupport: location =>
    location.pathname === '/reader' ||
    location.pathname.startsWith('/reader/') ||
    location.pathname === '/welcome'
      ? null
      : 'Catglish only works on the Reader page here. Paste text into the Reader and submit first.',
  contentSelector: '#enx-reader-article',
  // The user may paste a single short paragraph.
  minTextLength: 1,
  contentVolatility: 'static',
  clickBinding: 'bubble',
}

// --- RSSX Reader (ADR-033) ------------------------------------------------
// A Vue SPA: picking an Article swaps the reading pane in place and rewrites
// the query string with router.replace, which the Navigation API reports as
// a navigate event. The Reader renders exactly one <article> -- the open one
// (title + Feed body) -- and only while one is open; the feed and article
// columns are <section>s. So plain semantic HTML is the whole contract.

const RSSX_ADAPTER: SiteAdapter = {
  name: 'rssx',
  matches: (location, origins) => isHostOf(location, origins.rssxOrigins),
  contentSelector: 'article',
  // A Feed may carry only a title and a one-line summary.
  minTextLength: 1,
  contentVolatility: 'spa',
  readySelector: 'article',
  clickBinding: 'bubble',
}

// --- Wikipedia ------------------------------------------------------------
// The generic selectors miss here, and the whole page holds the language
// menu (中文, 粵語, ...), which trips the Chinese-article check. The article
// body is the parser output inside #mw-content-text, the same on the
// desktop and mobile (.m.) sites.

const WIKIPEDIA_HOST = /(^|\.)wikipedia\.org$/

const WIKIPEDIA_ADAPTER: SiteAdapter = {
  name: 'wikipedia',
  matches: location => WIKIPEDIA_HOST.test(location.hostname),
  contentSelector: '#mw-content-text .mw-parser-output',
  minTextLength: 100,
  contentVolatility: 'static',
  clickBinding: 'bubble',
}

// --- Standard Ebooks --------------------------------------------------------
// A book's text pages (/ebooks/<author>/<title>[/<translator>]/text/...)
// mark the blocks under <main> with EPUB `type` tokens. The article is the
// body matter plus the front and back matter the reader reads as prose
// (introduction, epigraph, endnotes, ...). On a single-page book that is
// each such <section> or story/poem <article>; on a per-chapter page it can
// be <main> itself (body matter) or the <section> inside it (/text/introduction).
// Boilerplate (title page, imprint, table of contents, colophon,
// uncopyright) and any type not listed stay out, so their pages
// (/text/imprint, /text/colophon, ...) get the whole page.
//
// The pages are XHTML, where `epub:type` is `type` in the OPS namespace:
// `*|type` matches it in Chromium. Plain HTML has a literal `epub:type`
// attribute, which only the escaped name matches (and which is all jsdom
// supports).

const STANDARD_EBOOKS_HOST = /(^|\.)standardebooks\.org$/
const STANDARD_EBOOKS_TEXT_PATH = /^\/ebooks\/.+\/text(\/|$)/

/** Chapter-edition identity, shared by article recording and resume validation. */
export function standardEbooksChapterBook(url: URL): string | null {
  if (!STANDARD_EBOOKS_HOST.test(url.hostname)) return null
  const chapter = /^(\/ebooks\/.+\/text)\/(?!single-page(?:\/|$))[^/]+\/?$/.exec(
    url.pathname
  )
  return chapter ? url.origin + chapter[1] : null
}
const STANDARD_EBOOKS_ARTICLE_TYPES = [
  'bodymatter',
  'introduction',
  'preface',
  'foreword',
  'prologue',
  'epilogue',
  'afterword',
  'epigraph',
  'dedication',
  'endnotes',
]
const STANDARD_EBOOKS_ARTICLE_SELECTOR = STANDARD_EBOOKS_ARTICLE_TYPES.flatMap(
  type => [`[*|type~="${type}"]`, `[epub\\:type~="${type}"]`]
).join(', ')

const STANDARD_EBOOKS_ADAPTER: SiteAdapter = {
  name: 'standard-ebooks',
  matches: location =>
    STANDARD_EBOOKS_HOST.test(location.hostname) &&
    STANDARD_EBOOKS_TEXT_PATH.test(location.pathname),
  contentSelector: STANDARD_EBOOKS_ARTICLE_SELECTOR,
  wholePageOnMiss: true,
  // A collection's poem can be a few lines.
  minTextLength: 1,
  contentVolatility: 'static',
  clickBinding: 'bubble',
  bookKey: href => standardEbooksChapterBook(new URL(href)) ?? href,
}

// --- AWS docs ---------------------------------------------------------------
// The guides render their article into #main-col-body after load. The
// built-in selectors would take a feedback widget's thank-you message
// (`.content`) instead. The initial run waits for the column (readySelector);
// a page without it (a landing or index page, a changed layout) waits out
// the timeout and gets the whole page.

const AWS_DOCS_ADAPTER: SiteAdapter = {
  name: 'aws-docs',
  matches: location => location.hostname === 'docs.aws.amazon.com',
  contentSelector: '#main-col-body',
  wholePageOnMiss: true,
  minTextLength: 100,
  contentVolatility: 'static',
  readySelector: '#main-col-body',
  clickBinding: 'bubble',
}

// --- 163 Mail (ADR-154) -----------------------------------------------------

const MAIL_163_ORIGIN = 'https://mail.163.com'
const MAIL_163_BODY_PATH = '/js6/read/readhtml3.jsp'
const MAIL_163_SCROLL_CONTAINER = '.frame-main-cont-body[id$="_ScrollDiv"]'
const MAIL_163_BODY_FRAME = `${MAIL_163_SCROLL_CONTAINER} [id$="_dvContent"] > iframe[id$="_frameBody"][name$="_frameBody"]`

function selectMail163Document(page: ParentNode): DiscoverySelection {
  let selection: FrameSelection | null = null
  for (const iframe of page.querySelectorAll<HTMLIFrameElement>(MAIL_163_BODY_FRAME)) {
    const prefix = iframe.id.slice(0, -'_frameBody'.length)
    const content = iframe.parentElement
    if (
      iframe.name !== iframe.id ||
      content?.id !== prefix + '_dvContent' ||
      content.closest(MAIL_163_SCROLL_CONTAINER)?.id !== prefix + '_ScrollDiv'
    ) {
      continue
    }
    const child = iframe.contentDocument
    const location = child?.location
    if (
      !child ||
      location?.origin !== MAIL_163_ORIGIN ||
      location.pathname !== MAIL_163_BODY_PATH
    ) continue
    const { width, height } = iframe.getBoundingClientRect()
    if (width <= 0 || height <= 0 || hiddenThroughAncestor(iframe, true)) continue
    if (selection) return { eligible: true, selection: null }
    selection = { iframe, document: child }
  }
  return { eligible: true, selection }
}

const MAIL_163_BODY_ADAPTER: SiteAdapter = {
  ...DEFAULT_ADAPTER,
  name: 'mail-163-body',
  matches: location =>
    location.origin === MAIL_163_ORIGIN && location.pathname === MAIL_163_BODY_PATH,
  contentSelector: 'div#content.netease_mail_readhtml',
  minTextLength: 0,
  exactArticleBounds: true,
}

// --- tomeshelf (ADR-088) ----------------------------------------------------
// Recognised by its generator meta on any host (self-hosted instances). Host
// adapters above still win. Matches is never used for host resolution; the
// page signal is checked after every host adapter misses.

const tomeshelfAdapter = (page?: ParentNode): SiteAdapter => ({
  name: 'tomeshelf',
  matches: () => false,
  contentSelector: '#tomeshelf-content',
  minTextLength: 1,
  contentVolatility: 'spa',
  readySelector: '#tomeshelf-content',
  clickBinding: 'bubble',
  bookKey: href => {
    const id = page ? tomeshelfBookId(page) : null
    return id ? tomeshelfBookKey(href, id) : href
  },
})

// Non-default host adapters, checked in order before page-signal adapters.
const HOST_ADAPTERS: SiteAdapter[] = [
  X_ADAPTER,
  READER_ADAPTER,
  RSSX_ADAPTER,
  WIKIPEDIA_ADAPTER,
  STANDARD_EBOOKS_ADAPTER,
  AWS_DOCS_ADAPTER,
  MAIL_163_BODY_ADAPTER,
]

/** The adapter's overrides for WordProcessor.findLookupArea(). */
export function lookupAreaOptions(adapter: SiteAdapter): LookupAreaOptions {
  return {
    contentSelector: adapter.contentSelector,
    wholePageOnMiss: adapter.wholePageOnMiss,
    minTextLength: adapter.minTextLength,
    focusedNodeResolver: adapter.focusedNodeResolver,
  }
}

export function resolveSiteAdapter(
  location: PageLocation,
  origins: SiteOrigins,
  options?: ResolveSiteAdapterOptions
): SiteAdapter {
  const page = options?.page
  if (page && location.origin === MAIL_163_ORIGIN && location.pathname === '/js6/main.jsp') {
    return {
      ...DEFAULT_ADAPTER,
      name: 'mail-163',
      resolveSelectedDocument: () => selectMail163Document(page),
    }
  }
  if (options?.sticky === 'tomeshelf') return tomeshelfAdapter(options?.page)
  const host =
    HOST_ADAPTERS.find(adapter => adapter.matches(location, origins)) ?? null
  if (host) return host
  if (options?.page && isTomeshelfGenerator(options.page)) {
    return tomeshelfAdapter(options?.page)
  }
  return DEFAULT_ADAPTER
}

/**
 * Whether the user may choose the article area on this page (ADR-073). X, the
 * Catglish reader and RSSX find their own areas, and a page its adapter rules
 * out has nothing to choose. The popup asks this of the tab URL, so it never
 * injects the content script just to learn it.
 */
export function articleChoiceAvailable(
  location: PageLocation,
  origins: SiteOrigins
): boolean {
  const adapter = resolveSiteAdapter(location, origins)
  return (
    !['x', 'reader', 'rssx'].includes(adapter.name) &&
    !adapter.pageSupport?.(location)
  )
}
