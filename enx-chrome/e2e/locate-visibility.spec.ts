import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, test } from './fixtures'
import { openLocateFixture, type locateFixtures } from './locate-fixtures'

const compile = (name: string) =>
  ts.transpileModule(readFileSync(`src/lib/${name}.ts`, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText

const sources = {
  utils: compile('rangeUtils'),
  visibility: compile('sentenceVisibility'),
}

const cases = [
  { fixture: 'wide', visible: true, scroll: 0 },
  { fixture: 'wide', visible: false, scroll: 20 },
  { fixture: 'partial', visible: true, scroll: 80 },
  { fixture: 'nested', visible: true, scroll: 0 },
  { fixture: 'nested', visible: false, scroll: 20 },
  { fixture: 'inline', visible: false, scroll: 0 },
  { fixture: 'wrapped', visible: true, scroll: 0 },
  { fixture: 'columns', visible: true, scroll: 0 },
  { fixture: 'columns', visible: false, scroll: 100 },
  { fixture: 'empty', visible: false, scroll: 0 },
] as const satisfies readonly {
  fixture: keyof typeof locateFixtures
  visible: boolean
  scroll: number
}[]

for (const scenario of cases) {
  test(`${scenario.fixture} at scroll ${scenario.scroll} is ${scenario.visible ? 'visible' : 'hidden'}`, async ({
    page,
  }) => {
    await openLocateFixture(page, scenario.fixture)
    const result = await page.evaluate(
      ({ sources, scroll, fixture }) => {
        const utils = {}
        new Function('exports', sources.utils)(utils)
        const visibility = {} as typeof import('../src/lib/sentenceVisibility')
        new Function('exports', 'require', sources.visibility)(
          visibility,
          () => utils
        )
        const container = document.querySelector('#sentence')!
        const clip = document.querySelector('#clip')
        if (clip) clip.scrollLeft = scroll
        const range = document.createRange()
        range.selectNodeContents(container)
        if (fixture === 'partial') {
          range.setStart(container.firstChild!, 10)
          range.setEnd(container.firstChild!, 16)
        }
        return {
          visible: visibility.isSentenceRangeVisible(range),
          clientWidth: clip?.clientWidth,
          clientHeight: clip?.clientHeight,
          fragments: visibility
            .sentenceFragments(range)
            .map(({ rect, clip }) => ({
              rect: {
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
              },
              clip,
            })),
        }
      },
      { sources, scroll: scenario.scroll, fixture: scenario.fixture }
    )
    expect(result.visible).toBe(scenario.visible)
    const { fragments } = result
    if (scenario.fixture === 'empty') {
      expect(fragments).toEqual([])
      return
    }
    const first = fragments[0]
    expect(first.rect.right).toBeGreaterThan(first.rect.left)
    expect(first.rect.bottom).toBeGreaterThan(first.rect.top)
    switch (scenario.fixture) {
      case 'wide':
        expect(fragments).toHaveLength(1)
        expect(first.clip).toEqual({ left: 5, right: 133, top: 5, bottom: 37 })
        expect(first.rect.left).toBe(9 - scenario.scroll)
        break
      case 'partial':
        expect(fragments).toHaveLength(1)
        expect(first.rect.left).toBeGreaterThan(0)
        expect(first.rect.right).toBeLessThan(120)
        expect(first.rect.right - first.rect.left).toBeCloseTo(57.6, 0)
        break
      case 'nested':
        expect(first.clip.left).toBe(5)
        expect(first.clip.right).toBe(5 + result.clientWidth!)
        expect(result.clientHeight).toBeGreaterThan(40)
        expect(first.clip.bottom).toBe(45)
        expect(first.rect.left).toBe(5 - scenario.scroll)
        break
      case 'inline':
        expect(fragments).toHaveLength(2)
        expect(fragments[1].clip.left).toBeGreaterThan(first.clip.left)
        expect(fragments[1].clip.bottom).toBe(400)
        expect(fragments[1].rect.left).toBeLessThan(fragments[1].clip.left)
        break
      case 'wrapped':
        expect(first.clip.bottom).toBe(400)
        expect(fragments.at(-1)!.rect.bottom).toBeGreaterThan(400)
        break
      case 'columns':
        expect(first.clip.right).toBe(200)
        expect(first.clip.bottom).toBe(80)
        expect(fragments.at(-1)!.rect.right).toBeGreaterThan(200)
        expect(first.rect.left).toBe(0 - scenario.scroll)
        break
    }
  })
}
