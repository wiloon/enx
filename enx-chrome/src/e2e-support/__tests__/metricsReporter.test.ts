/** @jest-environment node */
// jscpd:ignore-start (twin of enx-ui/src/e2e-auth/metrics-reporter.test.ts: the reporter is a deliberate copy, so its test is too)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  FullConfig,
  FullResult,
  Suite,
  TestCase,
  TestResult,
} from '@playwright/test/reporter'
import MetricsReporter from '../../../e2e/metrics-reporter'

type Status = TestResult['status']

function result(
  status: Status,
  requests: number | null,
  retry = 0
): TestResult {
  return {
    status,
    retry,
    attachments:
      requests === null
        ? []
        : [
            {
              name: 'clerk-client-requests',
              contentType: 'application/json',
              body: Buffer.from(JSON.stringify({ count: requests })),
            },
          ],
  } as unknown as TestResult
}

function testCase(
  id: string,
  title: string,
  outcome: ReturnType<TestCase['outcome']>
): TestCase {
  return {
    id,
    outcome: () => outcome,
    titlePath: () => ['', 'chromium', 'a.spec.ts', title],
    parent: { project: () => ({ name: 'chromium' }) },
  } as unknown as TestCase
}

function run(dir: string) {
  const reporter = new MetricsReporter()
  const passing = testCase('1', 'passes', 'expected')
  const flaky = testCase('2', 'flaky', 'flaky')
  const skipped = testCase('3', 'skipped', 'skipped')
  const interrupted = testCase('4', 'interrupted', 'unexpected')
  const blocked = testCase('5', 'blocked', 'skipped')
  const plain = testCase('6', 'no attachment', 'expected')
  const all = [passing, flaky, skipped, interrupted, blocked, plain]
  reporter.onBegin(
    { configFile: path.join(dir, 'playwright.config.ts') } as FullConfig,
    { allTests: () => all } as Suite
  )
  reporter.onStdOut('[e2e-clerk-signin] kind=setup pid=1\n', passing)
  reporter.onStdOut(
    '[e2e-clerk-signin] kind=per-test pid=2\nnoise\n[e2e-clerk-signin] kind=setup pid=2\n',
    flaky
  )
  reporter.onStdOut(Buffer.from('[e2e-clerk-signin] kind=isolated\n'))
  reporter.onStdOut('other output\n', passing)
  reporter.onTestEnd(passing, result('passed', 2))
  reporter.onTestEnd(flaky, result('failed', 3))
  reporter.onTestEnd(flaky, result('passed', 4, 1))
  reporter.onTestEnd(skipped, result('skipped', null))
  reporter.onTestEnd(interrupted, result('interrupted', 1))
  reporter.onTestEnd(plain, result('passed', null))
  const logs: string[] = []
  const spy = jest.spyOn(console, 'log').mockImplementation((m) => {
    logs.push(String(m))
  })
  try {
    reporter.onEnd({ status: 'passed', duration: 125_000 } as FullResult)
  } finally {
    spy.mockRestore()
  }
  return logs
}

describe('metrics reporter', () => {
  let dir: string
  let logs: string[]
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-metrics-'))
    logs = run(dir)
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const json = () =>
    JSON.parse(
      fs.readFileSync(path.join(dir, 'test-results/e2e-metrics.json'), 'utf8')
    )

  it('sums sign-ins by kind over every marker line, several per chunk', () => {
    expect(json().signIns).toEqual({ setup: 2, 'per-test': 1, isolated: 1 })
  })

  it('sums requests over all attempts and labels tests without a count', () => {
    const m = json()
    expect(m.clerkClientRequests).toBe(10)
    expect(m.uncountedTests).toBe(2)
    expect(m.note).toMatch(/Node-side requests/)
    const flaky = m.tests.find((t: { title: string }) =>
      t.title.includes('flaky')
    )
    expect(flaky).toMatchObject({
      project: 'chromium',
      attempts: 2,
      requests: 7,
      signIns: { 'per-test': 1, setup: 1 },
    })
  })

  it('classifies outcomes from the final state and takes elapsed from the run', () => {
    const m = json()
    expect(m.outcomes).toEqual({
      passed: 2,
      failed: 0,
      flaky: 1,
      skipped: 1,
      interrupted: 1,
      didNotRun: 1,
    })
    expect(m.elapsedMs).toBe(125_000)
  })

  it('writes a markdown table with the exclusion note', () => {
    const md = fs.readFileSync(
      path.join(dir, 'test-results/e2e-metrics.md'),
      'utf8'
    )
    expect(md).toContain(
      '| `clerk.signIn()` calls | 4 (setup 2, per-test 1, isolated 1) |'
    )
    expect(md).toContain(
      '| Clerk `GET /v1/client` requests (browser contexts only) | 10 |'
    )
    expect(md).toContain('| Elapsed | 125.0 s |')
    expect(md).toContain('| Flaky | 1 |')
    expect(md).toMatch(/Node-side requests/)
  })

  it('prints one summary line that counts() would not read as Playwright output', () => {
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^e2e-metrics:/)
    expect(logs[0]).not.toMatch(
      /^ *[0-9]+ (passed|failed|flaky|skipped|did not run|interrupted)/
    )
  })

  it('counts a test with no result as did not run', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-metrics-'))
    try {
      const reporter = new MetricsReporter()
      const t = testCase('9', 'blocked', 'skipped')
      reporter.onBegin(
        { configFile: path.join(d, 'playwright.config.ts') } as FullConfig,
        { allTests: () => [t] } as Suite
      )
      const spy = jest.spyOn(console, 'log').mockImplementation(() => {})
      reporter.onEnd({ status: 'failed', duration: 1000 } as FullResult)
      spy.mockRestore()
      const m = JSON.parse(
        fs.readFileSync(path.join(d, 'test-results/e2e-metrics.json'), 'utf8')
      )
      expect(m.outcomes.didNotRun).toBe(1)
      expect(m.outcomes.skipped).toBe(0)
      expect(m.uncountedTests).toBe(0)
    } finally {
      fs.rmSync(d, { recursive: true, force: true })
    }
  })
})
// jscpd:ignore-end (end of the metrics reporter test twin)
