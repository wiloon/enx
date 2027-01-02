import { isExtensionContextInvalidated } from '@/lib/extensionContext'

describe('isExtensionContextInvalidated', () => {
  it("recognises Chrome's error, as an Error or a string", () => {
    expect(
      isExtensionContextInvalidated(new Error('Extension context invalidated.'))
    ).toBe(true)
    expect(
      isExtensionContextInvalidated('Extension context invalidated.')
    ).toBe(true)
    expect(isExtensionContextInvalidated(new Error('Failed to fetch'))).toBe(
      false
    )
    expect(isExtensionContextInvalidated(undefined)).toBe(false)
  })
})
