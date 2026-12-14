/** @jest-environment node */
import { readdirSync } from 'fs'
import { join } from 'path'
import { AUTH_SETUP_PROJECT } from '../../e2e/auth-state'
import { e2eProjects } from '../../e2e/e2e-projects'

// Playwright's runtime cannot load under Jest; the device descriptors are not
// what these tests check.
jest.mock('@playwright/test', () => ({
  devices: { 'Desktop Chrome': { viewport: { width: 1280, height: 720 } } },
}))

type Project = ReturnType<typeof e2eProjects>[number]

function byName(projects: Project[], name: string): Project | undefined {
  return projects.find((p) => p.name === name)
}

function must(projects: Project[], name: string): Project {
  const p = byName(projects, name)
  if (!p) throw new Error(`no project ${name}`)
  return p
}

function matches(re: unknown, text: string): boolean {
  return re instanceof RegExp && re.test(text)
}

// Playwright accepts one pattern or a list for grepInvert.
function excludes(p: Project, text: string): boolean {
  const { grepInvert } = p
  const list = Array.isArray(grepInvert) ? grepInvert : [grepInvert]
  return list.some((re) => matches(re, text))
}

const specFiles = readdirSync(join(__dirname, '../../e2e')).filter((f) =>
  f.endsWith('.spec.ts')
)

// Every real E2E spec filename the project's testMatch selects.
function matchedSpecs(p: Project): string[] {
  return specFiles.filter((f) => matches(p.testMatch, f))
}

describe('e2eProjects without credentials', () => {
  const projects = e2eProjects({ loginAvailable: false, includeMobile: true })

  it('leaves auth-setup out', () => {
    expect(byName(projects, AUTH_SETUP_PROJECT)).toBeUndefined()
  })

  it('lets chromium-signed-in run without dependencies', () => {
    expect(must(projects, 'chromium-signed-in').dependencies).toEqual([])
  })

  it('keeps chromium', () => {
    expect(byName(projects, 'chromium')).toBeDefined()
  })
})

describe('e2eProjects with credentials', () => {
  const projects = e2eProjects({ loginAvailable: true, includeMobile: true })

  it('puts auth-setup first, matching auth.setup.ts, with no retries', () => {
    const setup = projects[0]
    expect(setup.name).toBe(AUTH_SETUP_PROJECT)
    expect(matches(setup.testMatch, 'auth.setup.ts')).toBe(true)
    expect(setup.retries).toBe(0)
  })

  it('makes chromium-signed-in depend on auth-setup', () => {
    expect(must(projects, 'chromium-signed-in').dependencies).toEqual([
      AUTH_SETUP_PROJECT,
    ])
  })
})

describe.each([false, true])(
  'e2eProjects mobile switch (loginAvailable=%s)',
  (flag) => {
    // The literal the specs use, not the constant the filters are built from.
    const mobileTitle = 'a test @mobile'
    const nonSetup = [
      'chromium',
      'chromium-signed-in',
      'chromium-default-zh',
      'chromium-cn',
    ]

    it.each(nonSetup)('excludes @mobile from %s by default', (name) => {
      const projects = e2eProjects({
        loginAvailable: flag,
        includeMobile: false,
      })
      const p = must(projects, name)
      expect(excludes(p, mobileTitle)).toBe(true)
      expect(excludes(p, 'a plain test')).toBe(false)
    })

    it('still keeps @signed-in out of chromium when mobile is off', () => {
      const projects = e2eProjects({
        loginAvailable: flag,
        includeMobile: false,
      })
      expect(excludes(must(projects, 'chromium'), 'a test @signed-in')).toBe(
        true
      )
    })

    it('leaves the auth-setup project unchanged', () => {
      const off = e2eProjects({ loginAvailable: flag, includeMobile: false })
      const on = e2eProjects({ loginAvailable: flag, includeMobile: true })
      expect(byName(off, AUTH_SETUP_PROJECT)).toEqual(
        byName(on, AUTH_SETUP_PROJECT)
      )
      expect(byName(off, AUTH_SETUP_PROJECT)?.grepInvert).toBeUndefined()
    })

    it.each(nonSetup)('excludes nothing mobile from %s when on', (name) => {
      const projects = e2eProjects({
        loginAvailable: flag,
        includeMobile: true,
      })
      expect(excludes(must(projects, name), mobileTitle)).toBe(false)
    })
  }
)

describe.each([false, true])(
  'e2eProjects routing (loginAvailable=%s)',
  (flag) => {
    const projects = e2eProjects({ loginAvailable: flag, includeMobile: true })
    // The literal the specs use, not the constant the filters are built from.
    const signedInTitle = 'a test @signed-in'

    it('keeps @signed-in titles out of chromium only', () => {
      const p = must(projects, 'chromium')
      expect(excludes(p, signedInTitle)).toBe(true)
      expect(excludes(p, 'a plain test')).toBe(false)
    })

    it('sends only @signed-in titles to chromium-signed-in', () => {
      const { grep } = must(projects, 'chromium-signed-in')
      expect(matches(grep, signedInTitle)).toBe(true)
      expect(matches(grep, 'a plain test')).toBe(false)
    })

    it.each(['chromium', 'chromium-signed-in'])(
      'ignores the zh and cn specs in %s',
      (name) => {
        const { testIgnore } = must(projects, name)
        expect(matches(testIgnore, 'ui-default-zh.spec.ts')).toBe(true)
        expect(matches(testIgnore, 'cn-edition.spec.ts')).toBe(true)
        expect(matches(testIgnore, 'welcome.spec.ts')).toBe(false)
      }
    )

    it('runs only ui-default-zh.spec.ts on :3001', () => {
      const p = must(projects, 'chromium-default-zh')
      expect(matchedSpecs(p)).toEqual(['ui-default-zh.spec.ts'])
      expect(p.use?.baseURL).toBe('http://localhost:3001')
    })

    it('runs only cn-edition.spec.ts on :3002', () => {
      const p = must(projects, 'chromium-cn')
      expect(matchedSpecs(p)).toEqual(['cn-edition.spec.ts'])
      expect(p.use?.baseURL).toBe('http://localhost:3002')
    })
  }
)
