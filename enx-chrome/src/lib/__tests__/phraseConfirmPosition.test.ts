import { phraseConfirmPosition } from '../phraseConfirmPosition'

describe('phrase confirmation placement', () => {
  it.each([
    { forward: true, expected: { top: 87, left: 167 } },
    { forward: false, expected: { top: 67, left: 27 } },
  ])(
    'anchors at the multiline endpoint (forward: $forward)',
    ({ forward, expected }) => {
      const lines = [
        { left: 40, right: 150, top: 40, bottom: 60 },
        { left: 90, right: 180, top: 60, bottom: 80 },
      ]
      // The reverse endpoint needs room below its line without touching the next.
      expect(
        phraseConfirmPosition(lines, forward, { width: 200, height: 150 })
      ).toEqual(expected)
    }
  )

  it('flips above the endpoint near the bottom edge', () => {
    const lines = [{ left: 40, right: 100, top: 70, bottom: 90 }]
    expect(
      phraseConfirmPosition(lines, true, { width: 200, height: 100 })
    ).toEqual({ top: 37, left: 87 })
  })

  it.each([
    { forward: true, expected: { top: 74, left: 107 } },
    { forward: false, expected: { top: 7, left: 0 } },
  ])(
    'avoids all selected lines when flipping (forward: $forward)',
    ({ forward, expected }) => {
      const lines = [
        { left: 0, right: 100, top: 40, bottom: 60 },
        { left: 0, right: 100, top: 65, bottom: 85 },
      ]
      expect(
        phraseConfirmPosition(lines, forward, { width: 200, height: 100 })
      ).toEqual(expected)
    }
  )

  it.each([
    { forward: true, expected: 74 },
    { forward: false, expected: 0 },
  ])(
    'clamps the horizontal position at viewport edges (forward: $forward)',
    ({ forward, expected }) => {
      const lines = [{ left: 2, right: 99, top: 20, bottom: 40 }]
      expect(
        phraseConfirmPosition(lines, forward, { width: 100, height: 100 })
      ).toEqual({ top: 47, left: expected })
    }
  )

  it.each([true, false])(
    'uses the default position for empty lines (forward: %s)',
    forward => {
      expect(
        phraseConfirmPosition([], forward, { width: 100, height: 100 })
      ).toEqual({ top: 4, left: 4 })
    }
  )

  it('uses a tight space between selected rectangles when no padded space fits', () => {
    const lines = [
      { left: 0, right: 30, top: 0, bottom: 100 },
      { left: 62, right: 100, top: 0, bottom: 100 },
    ]
    const position = phraseConfirmPosition(lines, true, {
      width: 100,
      height: 100,
    })
    expect(position.left).toBe(36)
    expect(position.top).toBeGreaterThanOrEqual(0)
    expect(position.top + 26).toBeLessThanOrEqual(100)
  })
})
