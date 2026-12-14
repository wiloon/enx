import { acknowledgeAiNotice, shouldShowAiNotice } from '../aiNotice'
import type { ApiResponse, PreferencesData } from '@/types'

const prefs = (acked: boolean): ApiResponse<PreferencesData> => ({
  success: true,
  data: {
    aiWordFallbackNoticeAck: {
      value: acked,
      effective: acked,
      editable: true,
    },
  } as PreferencesData,
})

const setup = () => ({
  getPreferences: jest.fn<Promise<ApiResponse<PreferencesData>>, []>(),
  updatePreferences: jest.fn(),
})

describe('shouldShowAiNotice', () => {
  it('is false once the preference is set', async () => {
    const deps = setup()
    deps.getPreferences.mockResolvedValueOnce(prefs(true))
    expect(await shouldShowAiNotice(deps)).toBe(false)
  })

  it('is true while the preference is unset', async () => {
    const deps = setup()
    deps.getPreferences.mockResolvedValueOnce(prefs(false))
    expect(await shouldShowAiNotice(deps)).toBe(true)
  })

  it('is true when the read fails, throws or answers without the key', async () => {
    const deps = setup()
    deps.getPreferences
      .mockResolvedValueOnce({ success: false, error: 'Boom' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ success: true, data: {} as PreferencesData })
    expect(await shouldShowAiNotice(deps)).toBe(true)
    expect(await shouldShowAiNotice(deps)).toBe(true)
    expect(await shouldShowAiNotice(deps)).toBe(true)
  })
})

describe('acknowledgeAiNotice', () => {
  it('sets the preference', async () => {
    const deps = setup()
    deps.updatePreferences.mockResolvedValueOnce(prefs(true))
    await acknowledgeAiNotice(deps)
    expect(deps.updatePreferences).toHaveBeenCalledWith({
      aiWordFallbackNoticeAck: true,
    })
  })

  it('swallows a failed or throwing write', async () => {
    const deps = setup()
    deps.updatePreferences
      .mockResolvedValueOnce({ success: false })
      .mockRejectedValueOnce(new Error('offline'))
    await expect(acknowledgeAiNotice(deps)).resolves.toBeUndefined()
    await expect(acknowledgeAiNotice(deps)).resolves.toBeUndefined()
  })
})
