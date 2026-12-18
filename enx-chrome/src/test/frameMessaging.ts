export const noReceiverError = () =>
  new Error('Could not establish connection. Receiving end does not exist.')

// An untargeted message can receive a child reply even without a top listener.
export const routeToFrame =
  (topReply: (message: { action: string }) => unknown = noTopReceiver) =>
  async (
    _tabId: number,
    message: { action: string },
    options?: { frameId?: number }
  ) =>
    options?.frameId === 0
      ? topReply(message)
      : { success: false, adapter: 'child' }

export const noTopReceiver = () => {
  throw noReceiverError()
}
