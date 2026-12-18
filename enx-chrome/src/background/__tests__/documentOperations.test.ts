import type { ExactDocumentBrowser } from '../documentOperations'

const sender = { tab: { id: 7 }, frameId: 0, documentId: 'top-doc' }

function browser(): ExactDocumentBrowser {
  return {
    probe: jest.fn(),
    inject: jest.fn(async () => undefined),
    relay: jest.fn(),
  }
}

it('injects from a fresh handler instance without stored authorization', async () => {
  jest.resetModules()
  const first = await import('../documentOperations')
  jest.resetModules()
  const second = await import('../documentOperations')
  const injected = browser()

  await first.handleExactDocumentOperation(
    { type: 'injectExactDocument', generation: 1, documentId: 'child-doc' },
    sender,
    injected
  )
  await second.handleExactDocumentOperation(
    { type: 'injectExactDocument', generation: 2, documentId: 'child-doc' },
    sender,
    injected
  )

  expect(injected.inject).toHaveBeenCalledTimes(2)
  expect(injected.inject).toHaveBeenNthCalledWith(1, 7, 'child-doc')
  expect(injected.inject).toHaveBeenNthCalledWith(2, 7, 'child-doc')
  expect(chrome.storage.local.set).not.toHaveBeenCalled()
  expect(chrome.storage.session.set).not.toHaveBeenCalled()
  expect(chrome.permissions.request).not.toHaveBeenCalled()
})
