// Copied in enx-chrome/e2e/metrics-reporter.ts; change both together.
//
// Playwright reporter: the run's Clerk sign-in and request counts, so PRs paste
// measurements instead of retyping them. Writes test-results/e2e-metrics.json
// and .md beside the config (not outputDir, which a launcher may redirect) and
// prints one `e2e-metrics:` line. Never print a line that starts with a number
// and an outcome word: Baton reads those as Playwright's closing counts.

import fs from 'node:fs'
import path from 'node:path'
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from '@playwright/test/reporter'
import { CLERK_REQUESTS_ATTACHMENT } from './clerk-requests'

const MARKER = /^\[e2e-clerk-signin\] kind=(\S+)/gm

const NOTE =
  'Requests are browser-only (Node-side requests, such as clerkSetup() and clerk.signIn() backend calls and their retries, are excluded) and cover only the fixture context and contexts registered with countClerkRequests().'

type Outcomes = {
  passed: number
  failed: number
  flaky: number
  skipped: number
  interrupted: number
  didNotRun: number
}

type Entry = {
  attempts: number
  requests: number
  counted: boolean
  signIns: Record<string, number>
  lastStatus?: TestResult['status']
}

function bump(into: Record<string, number>, kind: string, by = 1): void {
  into[kind] = (into[kind] ?? 0) + by
}

function sumOf(values: Record<string, number>): number {
  return Object.values(values).reduce((a, b) => a + b, 0)
}

function describeKinds(values: Record<string, number>): string {
  const parts = Object.entries(values).map(([k, n]) => `${k} ${n}`)
  return parts.length ? ` (${parts.join(', ')})` : ''
}

export default class MetricsReporter implements Reporter {
  private configDir = process.cwd()
  private tests: TestCase[] = []
  private entries = new Map<string, Entry>()
  private signIns: Record<string, number> = {}

  onBegin(config: FullConfig, suite: Suite): void {
    if (config.configFile) this.configDir = path.dirname(config.configFile)
    this.tests = suite.allTests()
  }

  private entry(test: TestCase): Entry {
    let entry = this.entries.get(test.id)
    if (!entry) {
      entry = { attempts: 0, requests: 0, counted: false, signIns: {} }
      this.entries.set(test.id, entry)
    }
    return entry
  }

  onStdOut(chunk: string | Buffer, test?: TestCase): void {
    for (const match of chunk.toString().matchAll(MARKER)) {
      bump(this.signIns, match[1])
      if (test) bump(this.entry(test).signIns, match[1])
    }
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const entry = this.entry(test)
    entry.attempts += 1
    entry.lastStatus = result.status
    for (const attachment of result.attachments) {
      if (attachment.name !== CLERK_REQUESTS_ATTACHMENT || !attachment.body)
        continue
      entry.counted = true
      entry.requests += Number(
        JSON.parse(attachment.body.toString()).count ?? 0
      )
    }
  }

  private outcomeOf(test: TestCase): keyof Outcomes {
    const entry = this.entries.get(test.id)
    if (!entry || entry.attempts === 0) return 'didNotRun'
    if (entry.lastStatus === 'interrupted') return 'interrupted'
    const outcome = test.outcome()
    if (outcome === 'expected') return 'passed'
    if (outcome === 'unexpected') return 'failed'
    return outcome
  }

  onEnd(result: FullResult): void {
    const outcomes: Outcomes = {
      passed: 0,
      failed: 0,
      flaky: 0,
      skipped: 0,
      interrupted: 0,
      didNotRun: 0,
    }
    let requests = 0
    let uncountedTests = 0
    const tests = this.tests.map((test) => {
      const kind = this.outcomeOf(test)
      outcomes[kind] += 1
      const entry = this.entries.get(test.id)
      if (entry && entry.attempts > 0 && !entry.counted) uncountedTests += 1
      requests += entry?.requests ?? 0
      return {
        project: test.parent.project()?.name ?? '',
        title: test.titlePath().slice(2).join(' › '),
        outcome: kind,
        attempts: entry?.attempts ?? 0,
        signIns: entry?.signIns ?? {},
        requests: entry?.requests ?? 0,
      }
    })
    const metrics = {
      signIns: this.signIns,
      clerkClientRequests: requests,
      elapsedMs: result.duration,
      outcomes,
      uncountedTests,
      note: NOTE,
      tests,
    }

    const dir = path.join(this.configDir, 'test-results')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'e2e-metrics.json'),
      JSON.stringify(metrics, null, 2) + '\n'
    )
    fs.writeFileSync(path.join(dir, 'e2e-metrics.md'), this.markdown(metrics))

    const signInTotal = sumOf(this.signIns)
    console.log(
      `e2e-metrics: signIns=${signInTotal}${describeKinds(this.signIns)} clerkClientRequests=${requests} elapsed=${(result.duration / 1000).toFixed(1)}s passed=${outcomes.passed} failed=${outcomes.failed} flaky=${outcomes.flaky} skipped=${outcomes.skipped} interrupted=${outcomes.interrupted} didNotRun=${outcomes.didNotRun} uncountedTests=${uncountedTests}`
    )
  }

  private markdown(m: {
    signIns: Record<string, number>
    clerkClientRequests: number
    elapsedMs: number
    outcomes: Outcomes
    uncountedTests: number
  }): string {
    const o = m.outcomes
    return [
      '| Measure | Value |',
      '| --- | --- |',
      `| \`clerk.signIn()\` calls | ${sumOf(m.signIns)}${describeKinds(m.signIns)} |`,
      `| Clerk \`GET /v1/client\` requests (browser contexts only) | ${m.clerkClientRequests} |`,
      `| Elapsed | ${(m.elapsedMs / 1000).toFixed(1)} s |`,
      `| Passed | ${o.passed} |`,
      `| Failed | ${o.failed} |`,
      `| Flaky | ${o.flaky} |`,
      `| Skipped | ${o.skipped} |`,
      `| Interrupted | ${o.interrupted} |`,
      `| Did not run | ${o.didNotRun} |`,
      `| Tests without a request count | ${m.uncountedTests} |`,
      '',
      NOTE,
      '',
    ].join('\n')
  }
}
