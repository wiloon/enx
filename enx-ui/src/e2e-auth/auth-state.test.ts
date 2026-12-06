/** @jest-environment node */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  authStatePath,
  initAuthRunId,
  nextSignInStep,
  parseState,
  writeStateAtomically,
} from '../../e2e/auth-state'

const cookie = {
  name: 's',
  value: 'v',
  domain: 'localhost',
  path: '/',
  expires: -1,
  httpOnly: false,
  secure: false,
  sameSite: 'Lax' as const,
}

describe('authStatePath', () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
  })

  it('uses E2E_AUTH_STATE_FILE when set', () => {
    process.env.E2E_AUTH_STATE_FILE = '/tmp/x.json'
    expect(authStatePath()).toBe('/tmp/x.json')
  })

  it('shares one path once the run id is initialised before workers fork', () => {
    delete process.env.E2E_AUTH_STATE_FILE
    delete process.env.E2E_AUTH_RUN_ID
    initAuthRunId()
    const runnerPath = authStatePath()
    // A worker inherits the environment and must agree.
    expect(process.env.E2E_AUTH_RUN_ID).toBeTruthy()
    expect(authStatePath()).toBe(runnerPath)
  })

  it('keeps an existing run id', () => {
    delete process.env.E2E_AUTH_STATE_FILE
    process.env.E2E_AUTH_RUN_ID = 'fixed'
    initAuthRunId()
    expect(authStatePath().endsWith('enx-ui-fixed.json')).toBe(true)
  })
})

describe('parseState', () => {
  it.each([null, '', '{', 'null', '{"cookies":1,"origins":[]}'])(
    'rejects %p',
    (text) => expect(parseState(text)).toBeNull()
  )

  it('rejects a snapshot with nothing to sign in with', () => {
    expect(parseState('{"cookies":[],"origins":[]}')).toBeNull()
  })

  it('accepts a snapshot with cookies', () => {
    const text = JSON.stringify({ cookies: [cookie], origins: [] })
    expect(parseState(text)?.cookies).toHaveLength(1)
  })
})

describe('writeStateAtomically', () => {
  it('writes a readable snapshot and leaves no temporary file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-state-'))
    const file = path.join(dir, 'nested', 's.json')
    writeStateAtomically(file, { cookies: [cookie], origins: [] })
    expect(parseState(fs.readFileSync(file, 'utf8'))?.cookies).toHaveLength(1)
    expect(fs.readdirSync(path.dirname(file))).toEqual(['s.json'])
  })
})

describe('nextSignInStep', () => {
  const base = {
    usable: false,
    latestIsNewer: false,
    reloadedLatest: false,
    fallbackSignIns: 0,
  }

  it('is ready when the session is usable', () => {
    expect(nextSignInStep({ ...base, usable: true })).toBe('ready')
  })

  it('reloads a newer snapshot from disk first', () => {
    expect(nextSignInStep({ ...base, latestIsNewer: true })).toBe('reload')
  })

  it('signs in once as a fallback when nothing newer exists', () => {
    expect(nextSignInStep(base)).toBe('fallback')
    expect(
      nextSignInStep({ ...base, latestIsNewer: true, reloadedLatest: true })
    ).toBe('fallback')
  })

  it('fails on a second unusable session in the same worker', () => {
    expect(nextSignInStep({ ...base, fallbackSignIns: 1 })).toBe('fail')
  })
})
