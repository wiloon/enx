/**
 * @jest-environment node
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const CNB_DIR = path.resolve(__dirname, '../../../cnb')
const APP_DIR = path.resolve(__dirname, '../../..')

function runBuildScript(token: string | undefined) {
  const work = mkdtempSync(path.join(tmpdir(), 'enx-cnb-test-'))
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    ENX_CNB_SKIP_CREATOR: '1',
    ENX_WORK_DIR: work,
    ENX_APP_DIR: APP_DIR,
    ENX_IMAGE: 'example.invalid/enx-ui:test',
  }
  if (token !== undefined) env.SENTRY_AUTH_TOKEN = token
  const result = spawnSync('bash', [path.join(CNB_DIR, 'build.sh')], {
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
  })
  return {
    work,
    result,
    tokenFile: path.join(work, 'platform/env/SENTRY_AUTH_TOKEN'),
  }
}

describe('cnb/build.sh SENTRY_AUTH_TOKEN', () => {
  const dirs: string[] = []
  afterAll(() =>
    dirs.forEach((d) => rmSync(d, { recursive: true, force: true }))
  )

  it('writes a set token to the platform env and never logs it', () => {
    const { work, result, tokenFile } = runBuildScript('sntrys_secret_value')
    dirs.push(work)
    expect(result.status).toBe(0)
    expect(readFileSync(tokenFile, 'utf8')).toBe('sntrys_secret_value')
    expect(result.stdout + result.stderr).not.toContain('sntrys_secret_value')
  })

  it('writes no file for an empty token', () => {
    const { work, result, tokenFile } = runBuildScript('')
    dirs.push(work)
    expect(result.status).toBe(0)
    expect(existsSync(tokenFile)).toBe(false)
  })
})

describe('cnb/docker-build.sh', () => {
  it('forwards SENTRY_AUTH_TOKEN into the builder container', () => {
    const script = readFileSync(path.join(CNB_DIR, 'docker-build.sh'), 'utf8')
    expect(script).toContain('-e SENTRY_AUTH_TOKEN="${SENTRY_AUTH_TOKEN:-}"')
  })
})
