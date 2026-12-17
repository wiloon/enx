// #1866: the Read anyway retry. The real content script runs against a jsdom
// page and a fake background; the retry is an `enxRun` carrying the bypass
// flag and the rejected document's token.

import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import {
  backgroundAnswer,
  clickWord,
  installPageStubs,
  loadContentScript,
  loadSpaScript,
  settle,
  silenceConsole,
  standDownContentScripts,
  type Send,
  underlined,
  LIVE_ID,
} from '@/test/contentPageDriver'
import { showAllObserved } from '@/test/fakeIntersectionObserver'

jest.mock('@/config/env')

installPageStubs()

type Message = { type?: string; action?: string }
type Callback = (response: unknown) => void

const HAN = '字'.repeat(60)
const HAN_ARTICLE = `<article><p>${HAN} The quick fox jumps over the lazy dog. ${HAN}</p><p>The fox waits.</p></article>`
const ENGLISH_ARTICLE =
  '<article><p>The quick fox jumps over the lazy dog while the patient reader keeps reading this paragraph about animals.</p></article>'
// No selector matches: the whole page is the lookup area (ADR-034).
const MIXED_WHOLE_PAGE = `<header><h1>Short Fiction</h1><p>By <b>Joseph Conrad</b> ${HAN}</p></header><p>The quick fox runs.</p>`

let sent: Message[]
let access: 'signed-in' | 'anonymous'

const reviewWords = { success: true, reviewWords: [['fox', 1]] }
const fakeBackground = (message: Message, callback?: Callback) => {
  sent.push(message)
  const overrides = {
    learningAccess: () => ({ access }),
    getReviewWords: () => reviewWords,
  }
  callback?.(backgroundAnswer(message, overrides))
}

beforeEach(() => {
  silenceConsole()
  sent = []
  access = 'signed-in'
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(fakeBackground)
})

afterEach(() => {
  standDownContentScripts()
  CSS.highlights.clear()
  jest.restoreAllMocks()
})

const refuse = async (send: Send) => {
  const reply = await send({ action: 'enxRun' })
  expect(reply).toMatchObject({ success: false, reason: 'not-english' })
  return reply.documentToken as string
}
const readAnyway = (send: Send, documentToken: string) =>
  send({ action: 'enxRun', bypassLanguageCheck: true, documentToken })
const lookups = () =>
  sent.filter(m => m.type === 'getOneWord' || m.type === 'getAnonymousEntry')

describe('the not-english refusal', () => {
  it('carries the document token, and only that failure does', async () => {
    document.body.innerHTML = HAN_ARTICLE
    const send = await loadContentScript()
    const token = await refuse(send)
    expect(token).toEqual(expect.any(String))
    expect(token).not.toBe('')

    document.body.innerHTML = '<article><p>' + HAN + '</p></article>'
    const noWords = await send({ action: 'enxRun' })
    expect(noWords.documentToken).toBe(token) // same document, same token

    document.body.innerHTML = '<nav><a href="/a">Home page</a></nav>'
    const other = await send({ action: 'enxRun' })
    expect(other).toMatchObject({ success: false, reason: 'no-words' })
    expect(other).not.toHaveProperty('documentToken')
  })
})

describe('a retry with the bypass and the matching token', () => {
  it('enables the signed-in run and highlights the review word only in the English block', async () => {
    document.body.innerHTML = HAN_ARTICLE
    const send = await loadContentScript()
    const token = await refuse(send)

    expect(await readAnyway(send, token)).toEqual({
      success: true,
      completed: true,
    })
    showAllObserved()
    await settle()

    expect(underlined()).toEqual(['fox'])
  })

  it('enables the anonymous run, and a click on an article word looks it up', async () => {
    access = 'anonymous'
    document.body.innerHTML = HAN_ARTICLE
    const send = await loadContentScript()
    const token = await refuse(send)

    expect(await readAnyway(send, token)).toMatchObject({ success: true })
    await clickWord(document.querySelector('article p')!, 'fox')

    expect(lookups().map(m => m.type)).toEqual(['getAnonymousEntry'])
  })

  it('succeeds on a whole-page run with no highlight and no click lookup, and keeps selection lookup', async () => {
    document.body.innerHTML = MIXED_WHOLE_PAGE
    const send = await loadContentScript()
    const token = await refuse(send)

    expect(await readAnyway(send, token)).toMatchObject({ success: true })
    showAllObserved()
    await settle()
    expect(underlined()).toEqual([])

    await clickWord(document.querySelector('b')!.parentElement!, 'Conrad')
    expect(document.querySelectorAll('#enx-anchored-overlay')).toHaveLength(0)

    const text = document.querySelector('b')!.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 6)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    document
      .querySelector('b')!
      .dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await settle()
    // A selected word opens its popover.
    expect(document.querySelectorAll('#enx-anchored-overlay')).toHaveLength(1)
  })

  it('still ends no-words on a Han-only article', async () => {
    document.body.innerHTML = `<article><p>${HAN}</p></article>`
    const send = await loadContentScript()
    const token = await refuse(send)

    expect(await readAnyway(send, token)).toMatchObject({
      success: false,
      reason: 'no-words',
    })
  })
})

describe('the override covers one run', () => {
  it('is not kept: the next ordinary run applies the rule again', async () => {
    document.body.innerHTML = HAN_ARTICLE
    const send = await loadContentScript()
    const token = await refuse(send)
    expect(await readAnyway(send, token)).toMatchObject({ success: true })

    expect(await send({ action: 'enxRun' })).toMatchObject({
      success: false,
      reason: 'not-english',
    })
  })

  it('is not kept by a flag without the token: that is an ordinary run', async () => {
    document.body.innerHTML = HAN_ARTICLE
    const send = await loadContentScript()

    expect(
      await send({ action: 'enxRun', bypassLanguageCheck: true })
    ).toMatchObject({ success: false, reason: 'not-english' })
  })

  it('does not cover a fresh document: a reload gets the rule', async () => {
    document.body.innerHTML = HAN_ARTICLE
    const first = await loadContentScript()
    const token = await refuse(first)
    // The reload: the old script stands down, a new one loads in its place.
    ;(chrome.runtime as { id?: string }).id = undefined
    document.dispatchEvent(new Event(STAND_DOWN_EVENT))
    ;(chrome.runtime as { id?: string }).id = LIVE_ID
    const second = await loadContentScript()

    expect(await readAnyway(second, token)).toMatchObject({
      success: false,
      reason: 'not-english',
    })
  })

  it('runs a stale retry on an English page as an ordinary enable', async () => {
    document.body.innerHTML = HAN_ARTICLE
    const send = await loadContentScript()
    await refuse(send)
    document.body.innerHTML = ENGLISH_ARTICLE

    expect(await readAnyway(send, 'another-document')).toEqual({
      success: true,
      completed: true,
    })
  })

  it('applies the rule to an SPA rebuild after a Read anyway run', async () => {
    document.body.innerHTML = HAN_ARTICLE
    const { send, navigation } = await loadSpaScript()
    const token = await refuse(send)
    expect(await readAnyway(send, token)).toMatchObject({ success: true })
    showAllObserved()
    await settle()
    expect(underlined()).toEqual(['fox'])

    navigation.navigate('http://localhost/next')
    await new Promise(resolve => setTimeout(resolve, 200))
    await settle()
    showAllObserved()

    expect(underlined()).toEqual([])
  })
})

describe('useAutomaticArticle on a non-English article', () => {
  it('answers with the typed reason and the document token', async () => {
    document.body.innerHTML = HAN_ARTICLE
    const send = await loadContentScript()
    const token = await refuse(send)

    const reply = await send({ action: 'useAutomaticArticle' })

    expect(reply).toMatchObject({
      success: false,
      reason: 'not-english',
      documentToken: token,
    })
    expect(reply.error).toEqual(expect.stringContaining("isn't in English"))
  })

  it('leaves no article-choice error behind once Read anyway succeeds', async () => {
    document.body.innerHTML = HAN_ARTICLE
    const send = await loadContentScript()
    const token = await refuse(send)
    await send({ action: 'useAutomaticArticle' })
    expect((await send({ action: 'getArticleChoice' })).error).toEqual(
      expect.stringContaining("isn't in English")
    )

    expect(await readAnyway(send, token)).toMatchObject({ success: true })

    expect((await send({ action: 'getArticleChoice' })).error).toBeUndefined()
  })
})
