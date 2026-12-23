import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resetEnx } from '../dev-chrome-reset.mjs'

const extensionDirectory = '/tmp/enx-chrome-ext-homelab'
const origin = 'https://enx.wiloon.lab'
const extensionId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

function fixture() {
  const calls = []
  const send = async (method, params) => {
    calls.push([method, params])
    if (method === 'Extensions.getExtensions') {
      return { extensions: [{ id: extensionId, path: extensionDirectory }] }
    }
    if (method === 'Extensions.loadUnpacked') return { id: extensionId }
    return {}
  }
  return { calls, send }
}

test('reinstall uninstalls the selected extension without clearing the website', async () => {
  const { calls, send } = fixture()
  await resetEnx(send, {
    extensionDirectory,
    origin,
    reinstall: true,
    clearData: false,
  })
  assert.deepEqual(calls, [
    ['Extensions.getExtensions', {}],
    ['Extensions.loadUnpacked', { path: extensionDirectory }],
    ['Extensions.uninstall', { id: extensionId }],
  ])
})

test('clear data resets ENX extension and website storage without uninstalling', async () => {
  const { calls, send } = fixture()
  await resetEnx(send, {
    extensionDirectory,
    origin,
    reinstall: false,
    clearData: true,
  })
  assert.deepEqual(calls, [
    ['Extensions.getExtensions', {}],
    ['Storage.clearDataForOrigin', { origin, storageTypes: 'all' }],
    [
      'Storage.clearDataForOrigin',
      { origin: `chrome-extension://${extensionId}`, storageTypes: 'all' },
    ],
    ['Extensions.clearStorageItems', { id: extensionId, storageArea: 'local' }],
    [
      'Extensions.clearStorageItems',
      { id: extensionId, storageArea: 'session' },
    ],
  ])
})

test('ordinary launch makes no reset requests', async () => {
  const { calls, send } = fixture()
  await resetEnx(send, {
    extensionDirectory,
    origin,
    reinstall: false,
    clearData: false,
  })
  assert.deepEqual(calls, [])
})

test('both flags clear the website before uninstalling the selected extension', async () => {
  const { calls, send } = fixture()
  await resetEnx(send, {
    extensionDirectory,
    origin,
    reinstall: true,
    clearData: true,
  })
  assert.deepEqual(calls, [
    ['Extensions.getExtensions', {}],
    ['Storage.clearDataForOrigin', { origin, storageTypes: 'all' }],
    ['Extensions.loadUnpacked', { path: extensionDirectory }],
    ['Extensions.uninstall', { id: extensionId }],
  ])
})
