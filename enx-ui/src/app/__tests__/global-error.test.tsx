import { render } from '@testing-library/react'
import GlobalError from '../global-error'

const mockCaptureIfEnabled = jest.fn()
jest.mock('@/lib/sentry/init', () => ({
  captureIfEnabled: (error: unknown) => mockCaptureIfEnabled(error),
}))

describe('global-error', () => {
  // It renders <html>, which React warns about inside a <div>.
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('reports the error once', () => {
    const error = new Error('boom')

    render(<GlobalError error={error} />)

    expect(mockCaptureIfEnabled).toHaveBeenCalledTimes(1)
    expect(mockCaptureIfEnabled).toHaveBeenCalledWith(error)
  })
})
