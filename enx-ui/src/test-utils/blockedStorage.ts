export async function withBlockedSessionStorage<T>(
  fn: () => T | Promise<T>
): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage')
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    get() {
      throw new DOMException('Access is denied', 'SecurityError')
    },
  })
  try {
    return await fn()
  } finally {
    if (original) {
      Object.defineProperty(window, 'sessionStorage', original)
    }
  }
}
