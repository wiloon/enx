import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, test } from './fixtures'
import { openLocateFixture } from './locate-fixtures'

const modules = [
  'lib/rangeUtils',
  'lib/sentenceVisibility',
  'lib/sentenceLocate',
  'lib/readingAnchor',
  'lib/readingPositions',
  'lib/savedPagesStore',
  'lib/articleText',
  'lib/lineBreaks',
  'lib/articleLanguage',
  'lib/selectionLookup',
  'lib/siteAdapters',
  'content/sentenceScroll',
  'content/tomeshelfLocate',
  'content/localSentenceLocate',
]

const scenarios = [
  ['wide', 'success'],
  ['nested', 'success'],
  ['partial', 'success'],
  ['wrapped', 'success'],
  ['columns', 'success'],
  ['columns', 'fitting columns'],
  ['inline', 'failure'],
  ['columns', 'hidden start'],
  ['columns', 'replacement'],
  ['columns', 'invalidated replacement'],
  ['columns', 'click'],
  ['columns', 'keydown'],
  ['columns', 'cleared'],
  ['columns', 'replaced'],
  ['columns', 'rollback'],
  ['columns', 'timeout'],
  ['columns', 'navigation'],
] as const
for (const [fixture, mode] of scenarios) {
  test(`locate ${fixture}: ${mode}`, async ({ page }) => {
    await openLocateFixture(page, fixture)
    const sources = Object.fromEntries(
      modules.map(path => [
        path.split('/').pop(),
        ts.transpileModule(readFileSync(`src/${path}.ts`, 'utf8'), {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
          },
        }).outputText,
      ])
    )
    const result = await page.evaluate(
      async ({ sources, fixture, mode }) => {
        const loaded: Record<string, object> = {}
        const load = (path: string) => {
          const key = path.split('/').pop()!
          if (loaded[key]) return loaded[key]
          const exports = (loaded[key] = {})
          new Function('exports', 'require', sources[key])(exports, load)
          return exports
        }
        const { createLocalSentenceLocate } = load(
          'localSentenceLocate'
        ) as typeof import('../src/content/localSentenceLocate')
        const { isSentenceRangeVisible, sentenceFragments } = load(
          'sentenceVisibility'
        ) as typeof import('../src/lib/sentenceVisibility')
        const { createSentenceScroll } = load(
          'sentenceScroll'
        ) as typeof import('../src/content/sentenceScroll')
        const root = document.querySelector('#sentence')!
        if (mode === 'fitting columns')
          root.textContent = 'One two three four five six.'
        const clip = document.querySelector('#clip') as HTMLElement | null
        document.body.style.minHeight = '1200px'
        const outer = clip ?? (root as HTMLElement)
        outer.style.marginTop = '600px'
        if (clip) clip.scrollLeft = 20
        if (fixture === 'partial') {
          outer.style.marginLeft = '760px'
          document.body.style.minWidth = '1400px'
          clip!.scrollLeft = 80
        }
        if (mode === 'hidden start')
          (root as HTMLElement).style.textIndent = '-30px'
        const rollback = [
          'rollback',
          'timeout',
          'navigation',
          'cleared',
          'replaced',
        ].includes(mode)
        const wrapper = document.createElement('div')
        if (rollback) {
          document.body.style.minWidth = '1800px'
          wrapper.style.cssText =
            'margin:600px 0 0 500px;width:300px;height:130px;overflow:auto;position:relative'
          clip!.before(wrapper)
          wrapper.append(clip!)
          clip!.style.cssText += ';margin:160px 0 0 250px;position:relative'
          for (const target of [clip!, wrapper]) {
            const spacer = document.createElement('div')
            spacer.style.cssText =
              'position:absolute;left:700px;top:500px;width:1px;height:1px'
            target.append(spacer)
          }
          window.scrollTo(17, 29)
          wrapper.scrollTo(31, 43)
          clip!.scrollTo(53, 67)
        }
        const positions = () => [
          window.scrollX,
          window.scrollY,
          wrapper.scrollLeft,
          wrapper.scrollTop,
          clip?.scrollLeft,
          clip?.scrollTop,
        ]
        const before = positions()
        let moved = before
        let release: () => void = () => {}
        let late: Promise<void> = Promise.resolve()
        const adapter = createSentenceScroll()
        const oldNode = root.firstChild
        let geometry: ReturnType<typeof sentenceFragments> = []
        let fresh = false
        const text = root.textContent!.trim()
        const sentence = fixture === 'partial' ? 'Short.' : text
        const offset = text.indexOf(sentence)
        const url = 'https://example.com/article'
        const scope = {
          document,
          navigationGeneration: 0,
          learningSession: {},
          accountGeneration: 0,
          subject: 'alice',
          url,
        }
        const name = 'enx-active-sentence'
        const prior = document.createRange()
        prior.selectNodeContents(root)
        const priorHighlight = new Highlight(prior)
        if (rollback) CSS.highlights.set(name, priorHighlight)
        const replacementHighlight = new Highlight(prior.cloneRange())
        const locate = createLocalSentenceLocate({
          ...adapter,
          async reveal(range, operation, resolve) {
            if (mode === 'replacement' || mode === 'invalidated replacement')
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  root.replaceChildren(
                    document.createTextNode(root.textContent!)
                  )
                })
              )
            await adapter.reveal(range, operation, resolve)
            moved = positions()
            if (
              rollback ||
              ['click', 'keydown', 'invalidated replacement'].includes(mode)
            ) {
              const deferred = new Promise<void>(done => {
                release = done
              })
              late = deferred.then(() =>
                operation.mutate(() => window.scrollTo(0, 0))
              )
              if (mode === 'navigation') scope.navigationGeneration++
              if (mode === 'click' || mode === 'keydown')
                document.dispatchEvent(new Event(mode))
              if (mode === 'invalidated replacement') locate.invalidate()
              if (mode === 'cleared' || mode === 'replaced') {
                locate.invalidate()
                if (mode === 'cleared') CSS.highlights.delete(name)
                else CSS.highlights.set(name, replacementHighlight)
              }
              if (
                [
                  'timeout',
                  'click',
                  'keydown',
                  'invalidated replacement',
                ].includes(mode)
              )
                await late
            }
          },
          scope: () => scope,
          roots: () => [root],
          visible: range => !rollback && isSentenceRangeVisible(range),
          commitHighlight: range => {
            CSS.highlights.set(name, new Highlight(range))
            fresh =
              range.startContainer.isConnected &&
              range.startContainer !== oldNode &&
              range.endContainer.isConnected &&
              range.endContainer !== oldNode
            geometry = sentenceFragments(range)
          },
          timeoutMs: 500,
        })
        const success = await locate.locate({
          owner: 'alice',
          bookKey: url,
          anchor: {
            sentence,
            before: text.slice(0, offset),
            after: text.slice(offset + sentence.length),
            offset,
            articleLength: text.length,
            sourceUrl: url,
            title: '',
            occurredAt: 0,
          },
        })
        const restored = positions()
        const highlight = CSS.highlights.get(name)
        const range = highlight && [...highlight][0]
        const committed = success ? range?.toString().trim() : ''
        const expectedHighlight =
          mode === 'cleared'
            ? undefined
            : mode === 'replaced'
              ? replacementHighlight
              : rollback
                ? priorHighlight
                : undefined
        release()
        await late
        return {
          success,
          committed,
          sentence,
          before,
          moved,
          restored,
          after: positions(),
          fresh,
          spansColumns: geometry.some(
            ({ rect }) => rect.left >= geometry[0].rect.left + 100
          ),
          connected:
            range?.startContainer.isConnected &&
            range?.endContainer.isConnected,
          highlightPreserved: success || highlight === expectedHighlight,
          highlightUnchanged: CSS.highlights.get(name) === highlight,
          contained: geometry.every(
            ({ rect, clip }) =>
              rect.left >= clip.left &&
              rect.right <= clip.right &&
              rect.top >= clip.top &&
              rect.bottom <= clip.bottom
          ),
          positiveStart: geometry.some(
            ({ rect, clip }, index) =>
              index === 0 &&
              rect.left >= clip.left &&
              rect.top >= clip.top &&
              rect.left < clip.right &&
              rect.top < clip.bottom
          ),
        }
      },
      { sources, fixture, mode }
    )
    const success = ['success', 'replacement', 'fitting columns'].includes(mode)
    expect(result.success).toBe(success)
    expect(result.committed).toBe(success ? result.sentence : '')
    expect(result.highlightPreserved).toBe(true)
    expect(result.highlightUnchanged).toBe(true)
    if (success) {
      expect(result.restored[1]).toBeGreaterThan(0)
      expect(result.positiveStart).toBe(true)
      expect(result.connected).toBe(true)
      expect(result.contained).toBe(
        mode === 'fitting columns' ||
          (fixture !== 'wrapped' && fixture !== 'columns')
      )
      if (mode === 'replacement') expect(result.fresh).toBe(true)
      if (mode === 'fitting columns') expect(result.spansColumns).toBe(true)
    } else if (mode === 'navigation') {
      expect(result.restored).toEqual(result.moved)
      expect(result.restored).not.toEqual(result.before)
    } else {
      expect(result.restored).toEqual(result.before)
      if (mode === 'rollback' || mode === 'timeout') {
        expect(result.before.every(value => value! > 0)).toBe(true)
        for (let axis = 0; axis < result.before.length; axis++)
          expect(result.moved[axis]).not.toBe(result.before[axis])
      }
    }
    expect(result.after).toEqual(result.restored)
  })
}
