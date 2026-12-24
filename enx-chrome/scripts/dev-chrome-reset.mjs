import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'

export async function resetEnx(
  send,
  { extensionDirectory, origin, reinstall, clearData }
) {
  if (!reinstall && !clearData) return
  const { extensions } = await send('Extensions.getExtensions', {})
  const extension = extensions.find(
    item =>
      item.path === extensionDirectory ||
      (item.path &&
        realpathSync.native(item.path) ===
          realpathSync.native(extensionDirectory))
  )
  if (!extension)
    throw new Error('Could not find the loaded ENX extension to reset')
  if (clearData) {
    await send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
    if (!reinstall) {
      await send('Storage.clearDataForOrigin', {
        origin: `chrome-extension://${extension.id}`,
        storageTypes: 'all',
      })
      for (const storageArea of ['local', 'session']) {
        await send('Extensions.clearStorageItems', {
          id: extension.id,
          storageArea,
        })
      }
    }
  }
  if (reinstall) {
    // Chromium marks --load-extension as command-line loaded. Register the
    // same bundle as unpacked first so the native uninstall API accepts it.
    const loaded = await send('Extensions.loadUnpacked', {
      path: extensionDirectory,
    })
    if (loaded.id !== extension.id)
      throw new Error('Unexpected extension ID during reinstall')
    await send('Extensions.uninstall', { id: loaded.id })
  }
}

// Run maintenance in a short-lived Chromium process on the same profile.
// The regular launch stays detached and needs no DevTools debugging flags.
export async function resetProfile(chromiumBin, chromeArgs, options) {
  const browser = spawn(
    chromiumBin,
    [
      ...chromeArgs,
      '--remote-debugging-pipe',
      '--enable-unsafe-extension-debugging',
      '--disable-session-crashed-bubble',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
  )
  const outgoing = browser.stdio[3]
  const incoming = browser.stdio[4]
  let nextId = 0
  let buffer = ''
  const pending = new Map()
  const exited = new Promise(resolve => {
    browser.on('exit', resolve)
    browser.on('error', () => resolve(null))
  })
  function rejectPending(error) {
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
  }
  browser.on('error', rejectPending)
  browser.on('exit', () =>
    rejectPending(new Error('Chromium exited during maintenance'))
  )
  outgoing.on('error', rejectPending)
  incoming.setEncoding('utf8')
  incoming.on('data', chunk => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      const request = pending.get(message.id)
      if (!request) continue
      pending.delete(message.id)
      if (message.error)
        request.reject(new Error(request.method + ': ' + message.error.message))
      else request.resolve(message.result)
    }
  })
  function send(method, params, sessionId) {
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`Timed out waiting for ${method}`))
      }, 15000)
      pending.set(id, {
        method,
        resolve: result => {
          clearTimeout(timer)
          resolve(result)
        },
        reject: error => {
          clearTimeout(timer)
          reject(error)
        },
      })
      outgoing.write(JSON.stringify({ id, method, params, sessionId }) + '\0')
    })
  }
  let exitCode
  try {
    const { targetId } = await send('Target.createTarget', {
      url: 'about:blank',
    })
    const { sessionId } = await send('Target.attachToTarget', {
      targetId,
      flatten: true,
    })
    let extensionSessionId
    await resetEnx(async (method, params) => {
      if (method === 'Extensions.clearStorageItems') {
        if (!extensionSessionId) {
          const extensionPage = await send('Target.createTarget', {
            url: `chrome-extension://${params.id}/manifest.json`,
          })
          const attached = await send('Target.attachToTarget', {
            targetId: extensionPage.targetId,
            flatten: true,
          })
          extensionSessionId = attached.sessionId
          await send(
            'Page.navigate',
            { url: `chrome-extension://${params.id}/manifest.json` },
            extensionSessionId
          )
        }
        return send(method, params, extensionSessionId)
      }
      return send(
        method,
        params,
        method.startsWith('Storage.') ? sessionId : undefined
      )
    }, options)
  } finally {
    // Browser.close flushes the profile before it is opened again.
    if (browser.exitCode === null && browser.signalCode === null) {
      await send('Browser.close', {}).catch(() => browser.kill())
    }
    const timeout = setTimeout(() => browser.kill('SIGKILL'), 5000)
    exitCode = await exited
    clearTimeout(timeout)
  }
  if (exitCode !== 0)
    throw new Error('Chromium did not close cleanly after maintenance')
}
