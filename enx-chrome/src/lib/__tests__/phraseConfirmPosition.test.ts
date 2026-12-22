import { phraseConfirmPosition } from '../phraseConfirmPosition'

describe('phrase confirmation placement', () => {
  it('uses a tight space between selected rectangles when no padded space fits', () => {
    const lines = [
      { left: 0, right: 30, top: 0, bottom: 100 },
      { left: 62, right: 100, top: 0, bottom: 100 },
    ]
    const position = phraseConfirmPosition(lines, true, {
      width: 100,
      height: 100,
    })
    expect(position.left).toBe(30)
    expect(position.top).toBeGreaterThanOrEqual(0)
    expect(position.top + 32).toBeLessThanOrEqual(100)
  })
})
