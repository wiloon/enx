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

const specFiles = readdirSync(join(__dirname, '../../e2e')).filter((f) =>
  f.endsWith('.spec.ts')
)

// Every real E2E spec filename the project's testMatch selects.
function matchedSpecs(p: Project): string[] {
  return specFiles.filter((f) => matches(p.testMatch, f))
}

describe('e2eProjects without credentials', () => {
  const projects = e2eProjects({ loginAvailable: false })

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
  const projects = e2eProjects({ loginAvailable: true })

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
  'e2eProjects routing (loginAvailable=%s)',
  (flag) => {
    const projects = e2eProjects({ loginAvailable: flag })
    // The literal the specs use, not the constant the filters are built from.
    const signedInTitle = 'a test @signed-in'

    it('keeps @signed-in titles out of chromium only', () => {
      const { grepInvert } = must(projects, 'chromium')
      expect(matches(grepInvert, signedInTitle)).toBe(true)
      expect(matches(grepInvert, 'a plain test')).toBe(false)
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
