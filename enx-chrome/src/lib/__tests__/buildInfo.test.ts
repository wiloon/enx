import { describeBuild, environmentTag } from '@/lib/buildInfo'

describe('environmentTag', () => {
  const api = 'https://api.example:8443'

  it('shows no tag on a production build', () => {
    expect(environmentTag('production', api)).toBeNull()
  })

  it.each([
    ['production-cn', 'CN', `China build (${api})`],
    ['homelab-cn', 'LAB CN', `HomeLab China build (${api})`],
    ['homelab', 'LAB', `HomeLab build (${api})`],
    ['homelab-test', 'LAB TEST', `HomeLab Test build (${api})`],
    ['development', 'DEV', `Development build (${api})`],
    ['test', 'TEST', `Test build (${api})`],
  ] as const)('tags a %s build as %s', (environment, text, title) => {
    expect(environmentTag(environment, api)).toEqual({ text, title })
  })
})

describe('describeBuild', () => {
  it('labels the build with its version', () => {
    expect(describeBuild({ version: '0.1.2.5' }).label).toBe('v0.1.2.5')
  })

  it('spells out version, target, commit and build time in UTC', () => {
    const { details } = describeBuild({
      version: '0.1.2',
      environment: 'production',
      commit: '1a2b3c4',
      builtAt: '2026-10-13T08:05:59.123Z',
    })

    expect(details).toBe(
      [
        'Catglish v0.1.2 (production)',
        'Commit 1a2b3c4',
        'Built 2026-10-13 08:05 UTC',
      ].join('\n')
    )
  })

  it.each(['production-cn', 'homelab-cn'])('includes %s in build details', environment => {
    expect(describeBuild({ version: '1.0.0', environment }).details).toBe(
      `Catglish v1.0.0 (${environment})`
    )
  })

  it('leaves out what the build did not record', () => {
    expect(describeBuild({ version: '0.0.0' }).details).toBe('Catglish v0.0.0')
  })

  it('leaves out a build time that is not a date', () => {
    expect(
      describeBuild({ version: '0.1.2', builtAt: 'not a date' }).details
    ).toBe('Catglish v0.1.2')
  })
})
