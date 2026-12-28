import {
  expect as baseExpect,
  test,
  type BrowserContext,
  type Worker,
} from '@playwright/test'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { launchExtensionProfile } from './fixtures'
import { scaled } from './timeout-scale'
import { holdAutoEnableStartup } from '../src/e2e-support/autoEnableStartup'

const expect = baseExpect.configure({ timeout: scaled(15_000) })
test.setTimeout(scaled(60_000))

type Event = { name: string; at: number; documentId?: string }
type StartupWorker = typeof globalThis & {
  __enxAutoEnableStartup: { events: Event[]; release: () => void }
}

const trace = (worker: Worker) =>
  worker.evaluate(
    () => (globalThis as StartupWorker).__enxAutoEnableStartup?.events ?? []
  )

const status = (worker: Worker, url: string) =>
  worker.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url })
    const [top] = await chrome.scripting.executeScript({
      target: { tabId: tab.id!, frameIds: [0] },
      func: () => location.href,
    })
    const documentId = top.documentId!
    try {
      const reply = await chrome.tabs.sendMessage(
        tab.id!,
        { action: 'getLearningModeStatus' },
        { documentId }
      )
      return { documentId, status: reply.status.status as string }
    } catch (error) {
      return { documentId, error: (error as Error).message }
    }
  }, url)

test('recovers the startup document and preserves persistent auto-enable', async ({
  headless,
}, testInfo) => {
  const profile = testInfo.outputPath('profile')
  await mkdir(profile, { recursive: true })
  const fixture = await readFile('e2e/test-fixtures/tomeshelf.html')
  const server = createServer((_request, response) =>
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(fixture)
  )
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const origin = `http://127.0.0.1:${port}`
  const pattern = origin + '/*'
  const registration = 'auto-enable:' + pattern
  let context: BrowserContext | undefined

  const launch = async (commandLineLoad = true) => {
    const launched = Date.now()
    context = await launchExtensionProfile({
      extensionDir: 'dist-e2e',
      uiLanguage: undefined,
      headless,
      profile,
      commandLineLoad,
      extraArgs: commandLineLoad ? [] : ['--restore-last-session'],
    })
    const isEnx = (worker: Worker) =>
      new URL(worker.url()).pathname === '/service-worker-loader.js'
    const worker =
      context.serviceWorkers().find(isEnx) ??
      (await context.waitForEvent('serviceworker', {
        predicate: isEnx,
        timeout: scaled(15_000),
      }))
    return { context, worker, launched }
  }
  const close = async () => {
    await context?.close()
    context = undefined
  }
  const registered = (worker: Worker) =>
    worker.evaluate(
      id => chrome.scripting.getRegisteredContentScripts({ ids: [id] }),
      registration
    )
  const waitForEvent = async (worker: Worker, name: string) =>
    expect
      .poll(async () => (await trace(worker)).map(event => event.name))
      .toContain(name)
  const confirmGrant = (worker: Worker) =>
    worker.evaluate(
      async origins => ({
        granted: (await chrome.permissions.getAll()).origins?.includes(
          origins[0]
        ),
        contains: await chrome.permissions.contains({ origins }),
        required: chrome.runtime
          .getManifest()
          .host_permissions?.includes(origins[0]),
        staticMatch: chrome.runtime
          .getManifest()
          .content_scripts?.some(script => script.matches?.includes(origins[0])),
      }),
      [pattern]
    )
  const measure = async (
    name: string,
    worker: Worker,
    launched: number,
    url: string,
    documentId?: string
  ) => {
    await waitForEvent(worker, 'receiver')
    const firstReply = await status(worker, url)
    const id = documentId ?? firstReply.documentId
    await expect
      .poll(() => status(worker, url))
      .toEqual({ documentId: id, status: 'ready' })
    await waitForEvent(worker, 'learning-ready')
    const events = await trace(worker)
    const at = (eventName: string, document?: string) =>
      events.find(
        event => event.name === eventName && event.documentId === document
      )!.at
    const probes = events.filter(
      event => event.name === 'probe' && event.documentId === id
    )
    expect(probes.length).toBeGreaterThan(0)
    expect(probes.length - 1).toBeLessThanOrEqual(4)
    expect(at('reconciled')).toBeLessThanOrEqual(at('detected', id))
    expect(at('listening', id)).toBeLessThanOrEqual(at('learning-ready', id))
    return {
      name,
      events,
      probes: probes.length,
      launchToWorkerMs: at('worker-ready') - launched,
      reconcileMs: at('reconciled') - at('reconcile-start'),
      detectionToReceiverMs: at('receiver', id) - at('detected', id),
    }
  }

  try {
    const seeded = await launch()
    const extensionId = new URL(seeded.worker.url()).host
    await waitForEvent(seeded.worker, 'reconciled')
    await seeded.worker.evaluate(
      key => chrome.storage.local.set({ [key]: true }),
      holdAutoEnableStartup
    )
    await close()

    // Set the optional grant while Chromium is closed. Subsequent launches use
    // Chromium's own permission store, including its script-injection checks.
    const file = join(profile, 'Default', 'Preferences')
    const preferences = JSON.parse(await readFile(file, 'utf8'))
    const extension = preferences.extensions.settings[extensionId]
    for (const key of ['active_permissions', 'granted_permissions']) {
      extension[key].explicit_host.push(pattern)
    }
    await writeFile(file, JSON.stringify(preferences))

    const prepared = await launch()
    expect(await confirmGrant(prepared.worker)).toEqual({
      granted: true,
      contains: true,
      required: false,
      staticMatch: false,
    })
    await waitForEvent(prepared.worker, 'held')
    expect(await registered(prepared.worker)).toEqual([])
    await close()

    const cold = await launch()
    await waitForEvent(cold.worker, 'held')
    const page = cold.context.pages()[0] ?? (await cold.context.newPage())
    await page.goto(origin + '/resume')
    const absent = await status(cold.worker, page.url())
    expect(absent.error).toContain('Receiving end does not exist')
    const absentAt = Date.now()
    await page.locator('#next-document').click()
    const chapter = origin + '/books/x/read/2'
    await expect(page).toHaveURL(chapter)
    expect(await status(cold.worker, chapter)).toEqual(absent)
    const releasedAt = Date.now()
    await cold.worker.evaluate(() =>
      (globalThis as StartupWorker).__enxAutoEnableStartup.release()
    )
    const missing = await measure(
      'missing',
      cold.worker,
      cold.launched,
      chapter,
      absent.documentId
    )
    expect(absentAt).toBeLessThanOrEqual(releasedAt)
    expect(releasedAt).toBeLessThanOrEqual(
      missing.events.find(event => event.name === 'reconcile-start')!.at
    )
    expect(await registered(cold.worker)).toHaveLength(1)
    await close()

    // Chromium's profile-loaded unpacked location is the form written by
    // Load unpacked in Extensions. A command-line load reinitializes the
    // extension on launch, which would discard the comparison registration.
    const installed = JSON.parse(await readFile(file, 'utf8'))
    const unpackedLocation = 4
    installed.extensions.settings[extensionId].location = unpackedLocation
    installed.extensions.ui = { ...installed.extensions.ui, developer_mode: true }
    await writeFile(file, JSON.stringify(installed))
    const persistent = await launch(false)
    await waitForEvent(persistent.worker, 'held')
    expect(await registered(persistent.worker)).toHaveLength(1)
    await expect
      .poll(() => persistent.context.pages().some(tab => tab.url() === chapter))
      .toBe(true)
    await expect
      .poll(() => status(persistent.worker, chapter))
      .toMatchObject({ status: 'ready' })
    await persistent.worker.evaluate(() =>
      (globalThis as StartupWorker).__enxAutoEnableStartup.release()
    )
    const current = await measure(
      'already current, restored tab',
      persistent.worker,
      persistent.launched,
      chapter
    )
    const newPage = await persistent.context.newPage()
    await newPage.goto(origin + '/resume')
    await expect
      .poll(() => status(persistent.worker, newPage.url()))
      .toMatchObject({ status: 'ready' })

    const evidence = {
      absentAt,
      releasedAt,
      missing,
      current,
      openedAfterStartup: 'ready',
    }
    await testInfo.attach('auto-enable-startup', {
      body: JSON.stringify(evidence, null, 2),
      contentType: 'application/json',
    })
    console.log('auto-enable-startup:', JSON.stringify(evidence))
  } finally {
    await close()
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    )
    await rm(profile, { recursive: true, force: true })
  }
})
