import { scaled } from './timeout-scale'
import { clerk } from '@clerk/testing/playwright'
import {
  test as base,
  chromium,
  type BrowserContext,
  type Page,
} from '@playwright/test'
import { existsSync } from 'fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { E2E_USER_EMAIL, UI_ORIGIN } from './auth'
import {
  CLERK_REQUESTS_ATTACHMENT,
  countClerkRequests,
  type ClerkRequestCounter,
} from './clerk-requests'
import { acquireTestingToken, hasClerkUser, signInMarked } from './clerk-signin'
import { awaitValidSession } from './helpers'
import { seedVocabulary } from './seed'
import {
  nextSignInStep,
  parseState,
  readStateText,
  writeStateAtomically,
  type StorageStateSnapshot,
} from './session-state'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/** Set via `use` in a Playwright config (see playwright.homelab.config.ts). */
export type ExtensionOptions = {
  /** Built extension to load, relative to enx-chrome/ (ADR-119: dist-e2e). */
  extensionDir: string
  /** enx-ui origin `signedIn` signs in on; the build must sync from it. */
  uiOrigin: string
  /**
   * Whether `signedIn` gives the user the fixture vocabulary. Seeding writes
   * the local throwaway database directly, so a deployed lane turns it off.
   */
  seedsVocabulary: boolean
  /**
   * Browser UI language, which picks the extension's _locales messages.
   * Unset follows the machine's own locale.
   */
  uiLanguage: string | undefined
  /**
   * Run-scoped snapshot `signedIn` restores instead of signing in per test
   * (ADR-120). Set only by the local config's `chromium-signed-in` project.
   */
  sharedSessionFile: string | undefined
  /** Optional host grant seeded in Chromium before the signed-in run. */
  seededHostGrant: string | undefined
}

type ExtensionFixtures = ExtensionOptions & {
  context: BrowserContext
  extensionId: string
  /**
   * Depend on this to run the test with a real Clerk session that the
   * extension has synced and enx-api has accepted (ADR-120).
   */
  signedIn: void
  /**
   * Running count of Clerk `GET /v1/client` requests in this test's persistent
   * context (auto fixture). Register extra contexts with `countClerkRequests`.
   */
  clerkRequests: ClerkRequestCounter
}

type WorkerFixtures = {
  /** Fetches a Clerk Testing Token once per worker (bot-detection bypass). */
  clerkTesting: void
}

/** sessionStorage flag: the init script must not reinstall the snapshot. */
const NO_RESTORE_KEY = 'enx-e2e-no-snapshot-restore'

function localStorageFor(
  snapshot: StorageStateSnapshot,
  uiOrigin: string
): { name: string; value: string }[] {
  const origin = new URL(uiOrigin).origin
  return snapshot.origins.find(o => o.origin === origin)?.localStorage ?? []
}

/**
 * Installs the saved snapshot into a fresh profile before Clerk starts on the
 * first UI navigation: cookies through `addCookies`, localStorage through an
 * init script that runs only on the exact `uiOrigin`. Returns the snapshot
 * text it loaded, or null when the file is missing, empty or malformed.
 */
export async function restoreSharedSession(
  context: BrowserContext,
  uiOrigin: string,
  file: string
): Promise<string | null> {
  const text = readStateText(file)
  const snapshot = parseState(text)
  if (!snapshot) return null
  await context.addCookies(snapshot.cookies)
  const items = localStorageFor(snapshot, uiOrigin)
  if (items.length > 0) {
    await context.addInitScript(
      ({ origin, items, noRestoreKey }) => {
        if (location.origin !== origin) return
        if (sessionStorage.getItem(noRestoreKey) !== null) return
        for (const { name, value } of items) {
          if (localStorage.getItem(name) === null) {
            localStorage.setItem(name, value)
          }
        }
      },
      { origin: new URL(uiOrigin).origin, items, noRestoreKey: NO_RESTORE_KEY }
    )
  }
  return text
}

/** Fallback sign-ins this worker process has made (ADR-120: at most one). */
let fallbackSignIns = 0

/**
 * Leaves `site` on the UI with a Clerk user, from the saved snapshot when it
 * works. Recovery order is `nextSignInStep`: a newer snapshot on disk, then one
 * fallback sign-in per worker, then a diagnostic failure.
 */
async function ensureSharedSession(
  context: BrowserContext,
  site: Page,
  uiOrigin: string,
  file: string
): Promise<void> {
  let loadedText = await restoreSharedSession(context, uiOrigin, file)
  let reloadedLatest = false
  for (;;) {
    await site.goto(`${uiOrigin}/`)
    await clerk.loaded({ page: site })
    const usable = await hasClerkUser(site)
    const latest = readStateText(file)
    const step = nextSignInStep({
      usable,
      latestIsNewer:
        latest !== null && latest !== loadedText && parseState(latest) !== null,
      reloadedLatest,
      fallbackSignIns,
    })
    if (step === 'ready') return
    if (step === 'reload') {
      const snapshot = parseState(latest)!
      await context.clearCookies()
      await context.addCookies(snapshot.cookies)
      await site.evaluate(
        items => {
          localStorage.clear()
          for (const { name, value } of items) localStorage.setItem(name, value)
        },
        localStorageFor(snapshot, uiOrigin)
      )
      loadedText = latest
      reloadedLatest = true
      continue
    }
    if (step === 'fail') {
      throw new Error(
        `Shared Clerk session unusable after this worker's fallback sign-in (state file ${file}, loaded ${loadedText === null ? 'nothing' : `${loadedText.length} bytes`})`
      )
    }
    fallbackSignIns++
    // Start clean, and keep the init script from putting the old snapshot back.
    await context.clearCookies()
    await site.evaluate(noRestoreKey => {
      sessionStorage.setItem(noRestoreKey, '1')
      localStorage.clear()
    }, NO_RESTORE_KEY)
    await site.goto(`${uiOrigin}/`)
    await clerk.loaded({ page: site })
    await signInMarked('fallback', { page: site, emailAddress: E2E_USER_EMAIL })
    if (!(await hasClerkUser(site))) {
      throw new Error(
        'Fallback sign-in finished but window.Clerk.user is missing'
      )
    }
    writeStateAtomically(file, await context.storageState())
    return
  }
}

export async function launchExtensionProfile({
  extensionDir,
  headless,
  viewport,
  uiLanguage,
  profile = '',
  extraArgs = [],
  commandLineLoad = true,
}: Pick<ExtensionOptions, 'extensionDir' | 'uiLanguage'> & {
  headless: boolean
  viewport?: { width: number; height: number } | null
  profile?: string
  extraArgs?: string[]
  commandLineLoad?: boolean
}) {
  const pathToExtension = path.join(__dirname, '..', extensionDir)
  if (!existsSync(path.join(pathToExtension, 'manifest.json'))) {
    throw new Error(
      `${extensionDir}/ is not built -- run \`pnpm build:e2e\` first (ADR-119)`
    )
  }

  // A fresh temporary profile per test, so chrome.storage never leaks
  // between tests. E2E_CHROMIUM_PATH reuses an already-installed Chromium
  // when this Playwright version's own build is not downloaded. It must be
  // Chromium: branded Chrome ignores --load-extension.
  //
  // `headless` comes from the config (and --headed). Headless only works
  // with full Chromium's new headless mode: channel 'chromium' keeps
  // Playwright off chromium-headless-shell, which cannot load extensions.
  const args = [
    ...(commandLineLoad
      ? [`--disable-extensions-except=${pathToExtension}`, `--load-extension=${pathToExtension}`]
      : []),
    '--no-sandbox',
    '--disable-setuid-sandbox',
  ]
  if (viewport === null) {
    args.push('--window-size=1400,900')
  }
  return chromium.launchPersistentContext(profile, {
    headless,
    channel: 'chromium',
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: [...args, ...extraArgs],
    ignoreDefaultArgs: commandLineLoad ? undefined : ['--disable-extensions'],
    // Chromium on Linux takes its UI language from LANGUAGE, not --lang.
    env: uiLanguage ? { ...process.env, LANGUAGE: uiLanguage } : undefined,
    viewport,
    // devices['Desktop Chrome'] injects deviceScaleFactor: 1; Playwright
    // rejects that pairing when viewport is null (Split View width checks).
    deviceScaleFactor: viewport === null ? undefined : 1,
  })
}

export async function seedHostGrant(profile: string, id: string, pattern: string) {
  const file = path.join(profile, 'Default', 'Preferences')
  const preferences = JSON.parse(await readFile(file, 'utf8'))
  const extension = preferences.extensions.settings[id]
  for (const key of ['active_permissions', 'granted_permissions']) {
    extension[key].explicit_host.push(pattern)
  }
  await writeFile(file, JSON.stringify(preferences))
}

/**
 * Custom test fixture that loads the Chrome extension
 * Usage:
 *   import { test, expect } from './fixtures';
 *   test('my test', async ({ context, extensionId, page }) => { ... });
 */
export const test = base.extend<ExtensionFixtures, WorkerFixtures>({
  extensionDir: ['dist-e2e', { option: true }],
  uiOrigin: [UI_ORIGIN, { option: true }],
  seedsVocabulary: [true, { option: true }],
  uiLanguage: [undefined, { option: true }],
  sharedSessionFile: [undefined, { option: true }],
  seededHostGrant: [undefined, { option: true }],

  // `viewport` is Playwright's built-in option. Default stays 1280×720; a
  // spec that needs the real window size (Split View innerWidth, ADR-089)
  // sets `test.use({ viewport: null })`.
  context: async ({ extensionDir, headless, viewport, uiLanguage, seededHostGrant }, use, info) => {
    const profile = seededHostGrant ? info.outputPath('profile') : undefined
    const launch = () => launchExtensionProfile({
      extensionDir, headless, viewport, uiLanguage, profile,
    })
    if (seededHostGrant && profile) {
      const initial = await launch()
      let id: string
      try {
        const worker = initial.serviceWorkers()[0] ?? await initial.waitForEvent('serviceworker')
        id = new URL(worker.url()).host
      } finally {
        await initial.close()
      }
      await seedHostGrant(profile, id, seededHostGrant)
    }
    const context = await launch()

    await use(context)
    await context.close()
  },

  // Counts only. Attached at teardown, so a failed attempt keeps its count.
  clerkRequests: [
    async ({ context }, use, testInfo) => {
      const counter: ClerkRequestCounter = { count: 0 }
      countClerkRequests(context, counter)
      await use(counter)
      await testInfo.attach(CLERK_REQUESTS_ATTACHMENT, {
        body: JSON.stringify({ count: counter.count }),
        contentType: 'application/json',
      })
    },
    { auto: true },
  ],

  extensionId: async ({ context }, use) => {
    // Wait for service worker (background script)
    let [background] = context.serviceWorkers()
    if (!background) {
      background = await context.waitForEvent('serviceworker')
    }

    const extensionUrl = background.url()
    const [, , extensionId] = extensionUrl.split('/')

    await use(extensionId)
  },

  clerkTesting: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      // Worker-scoped rather than a setup project: it sets CLERK_TESTING_TOKEN
      // on process.env, which only reaches the worker that ran it.
      await acquireTestingToken()
      await use()
    },
    { scope: 'worker' },
  ],

  // Its own timeout: the waits below (60s sign-in, 30s session sync) outlast
  // the default test timeout, and a test's setTimeout only starts counting
  // after its fixtures are set up.
  signedIn: [
    async (
      {
        context,
        extensionId,
        uiOrigin,
        seedsVocabulary,
        sharedSessionFile,
        clerkTesting: _,
      },
      use
    ) => {
      const site = await context.newPage()
      if (sharedSessionFile) {
        // ADR-120: reuse the run's saved session; sign in again only when it
        // is unusable, and at most once per worker process.
        await ensureSharedSession(context, site, uiOrigin, sharedSessionFile)
      } else {
        // Sign in on the website, exactly where a user would; the extension
        // picks the session up through syncHost (ADR-015).
        // clerk.signIn calls Clerk's Backend API and fails now and then with
        // an empty "Failed to sign in" error, so a fresh page retries it.
        await test
          .expect(async () => {
            await site.goto(`${uiOrigin}/`)
            await clerk.loaded({ page: site })
            if (!(await hasClerkUser(site))) {
              await signInMarked('per-test', {
                page: site,
                emailAddress: E2E_USER_EMAIL,
              })
            }
          })
          .toPass({ intervals: [1_000, 2_000, 5_000], timeout: scaled(60_000) })
      }

      await site.close()

      // Done only when the extension has synced the session AND enx-api accepted
      // its JWT: validateSession is GET /api/me through the background.
      // Use options.html rather than popup.html: popup mounts ClerkProvider with
      // __experimental_syncHostListener, which calls window.location.reload() on
      // syncHost cookie refreshes and destroys popup.evaluate mid-poll.
      const extPage = await context.newPage()
      await extPage.goto(`chrome-extension://${extensionId}/options.html`)
      const { id: localUserId } = await awaitValidSession(extPage)
      await extPage.close()

      // The user now exists in enx-api; give it the fixture vocabulary.
      if (seedsVocabulary) seedVocabulary(localUserId)

      await use()
    },
    { timeout: scaled(120_000) },
  ],
})

export { expect } from '@playwright/test'
