import {
  createLearningModeSession,
  type LearningModeSessionDeps,
} from '../learningModeSession'

type Listener = EventListener

const fakeTarget = () => {
  const registered = new Set<Listener>()
  return {
    registered,
    addEventListener: (_type: string, l: Listener) => void registered.add(l),
    removeEventListener: (_type: string, l: Listener) =>
      void registered.delete(l),
  }
}

const harness = () => {
  const doc = fakeTarget()
  const mql = fakeTarget()
  const root = document.createElement('div')
  const calls: string[] = []
  const click = jest.fn()
  const mouseup = jest.fn()
  const deps: LearningModeSessionDeps = {
    document: doc,
    matchMedia: () => mql,
    onColorSchemeChange: jest.fn(),
    documentListeners: [{ type: 'mouseup', listener: mouseup }],
    rootListeners: [{ type: 'click', listener: click }],
    hover: {
      start: () => void calls.push('hover.start'),
      dispose: () => void calls.push('hover.dispose'),
    },
    initialRunner: { cancel: () => void calls.push('runner.cancel') },
    spaRebuilder: {
      start: () => void calls.push('spa.start'),
      stop: () => void calls.push('spa.stop'),
      makeIsCurrent: () => () => true,
    },
    dropArticleBlocks: () => void calls.push('blocks.drop'),
  }
  return { deps, doc, mql, root, calls, mouseup }
}

describe('learning-mode session', () => {
  it('attach registers document and colour-scheme listeners; dispose removes them', () => {
    const { deps, doc, mql, mouseup } = harness()
    const session = createLearningModeSession(deps)
    session.attach()
    expect(doc.registered.has(mouseup)).toBe(true)
    expect(mql.registered.has(deps.onColorSchemeChange)).toBe(true)

    session.dispose()
    expect(session.isActive()).toBe(false)
    expect(doc.registered.size).toBe(0)
    expect(mql.registered.size).toBe(0)
  })

  it('does not attach once disposed, even before attachment', () => {
    const { deps, doc, mql, calls } = harness()
    const session = createLearningModeSession(deps)
    session.dispose()
    expect(session.attach({})).toBeUndefined()
    expect(doc.registered.size).toBe(0)
    expect(mql.registered.size).toBe(0)
    expect(calls).not.toContain('spa.start')
  })

  it('stops the SPA rebuilder only when this session started it', () => {
    const plain = harness()
    const a = createLearningModeSession(plain.deps)
    a.attach()
    a.dispose()
    expect(plain.calls).not.toContain('spa.stop')

    const spa = harness()
    const b = createLearningModeSession(spa.deps)
    b.attach({})
    b.dispose()
    expect(spa.calls).toContain('spa.stop')
  })

  it('binds article roots and releases them on dispose', () => {
    const { deps, root, calls } = harness()
    const session = createLearningModeSession(deps)
    session.attach()
    session.setArticleRoots([root], ['.skip'])
    root.dispatchEvent(new Event('click'))
    expect(session.articleRoots).toEqual([root])
    expect(session.lookupExclusions).toEqual(['.skip'])
    expect(calls).toContain('hover.start')

    session.dispose()
    const click = deps.rootListeners[0].listener as jest.Mock
    click.mockClear()
    root.dispatchEvent(new Event('click'))
    expect(click).not.toHaveBeenCalled()
    expect(session.articleRoots).toEqual([])
    expect(session.lookupExclusions).toEqual([])
    expect(calls).toContain('blocks.drop')
  })

  it('enable, disable, enable: the old session stays inactive and a repeated dispose leaves the new one alone', () => {
    const { deps, doc, mql, calls, mouseup } = harness()
    const old = createLearningModeSession(deps)
    old.attach({})
    old.dispose()

    const fresh = createLearningModeSession(deps)
    fresh.attach({})
    const before = calls.length

    old.dispose()
    old.setArticleRoots([document.createElement('p')], [])

    expect(old.isActive()).toBe(false)
    expect(fresh.isActive()).toBe(true)
    expect(calls.length).toBe(before)
    expect(doc.registered.has(mouseup)).toBe(true)
    expect(mql.registered.size).toBe(1)
    expect(fresh.articleRoots).toEqual([])
  })
})
