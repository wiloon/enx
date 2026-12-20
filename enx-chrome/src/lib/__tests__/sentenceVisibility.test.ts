import { fragmentsVisible } from '../sentenceVisibility'

const clip = { left: 0, top: 0, right: 100, bottom: 100 }
const fragment = (
  left: number,
  top: number,
  right: number,
  bottom: number
) => ({
  rect: { left, top, right, bottom },
  clip,
  available: { width: 100, height: 100 },
})

test('a fitting sentence must be fully contained', () => {
  expect(fragmentsVisible([fragment(10, 10, 90, 30)])).toBe(true)
  expect(fragmentsVisible([fragment(-1, 10, 90, 30)])).toBe(false)
  expect(fragmentsVisible([fragment(10, 90, 90, 110)])).toBe(false)
})

test('oversized sentences require a visible start and positive intersection', () => {
  expect(fragmentsVisible([fragment(10, 10, 150, 30)])).toBe(true)
  expect(fragmentsVisible([fragment(-10, 10, 150, 30)])).toBe(false)
  expect(fragmentsVisible([fragment(100, 10, 250, 30)])).toBe(false)
  expect(fragmentsVisible([fragment(10, 100, 150, 120)])).toBe(false)
  expect(fragmentsVisible([fragment(10, 10, 30, 150)])).toBe(true)
})

test('combined line or column extent can exceed the clip', () => {
  const first = fragment(10, 10, 90, 30)
  expect(fragmentsVisible([first, fragment(10, 110, 90, 130)])).toBe(true)
  expect(fragmentsVisible([first, fragment(120, 10, 200, 30)])).toBe(true)
  expect(
    fragmentsVisible([
      fragment(10, -20, 90, 0),
      first,
      fragment(10, 80, 90, 100),
    ])
  ).toBe(false)
})

test('each fragment must fit its own clip when the extent fits', () => {
  const second = { ...fragment(40, 10, 60, 30), clip: { ...clip, right: 50 } }
  expect(fragmentsVisible([fragment(10, 10, 30, 30), second])).toBe(false)
})

test('no positive area means hidden', () => {
  expect(fragmentsVisible([])).toBe(false)
  expect(fragmentsVisible([fragment(10, 10, 10, 30)])).toBe(false)
})

test('a partially offscreen scrollport does not make a fitting range oversized', () => {
  expect(
    fragmentsVisible([
      {
        ...fragment(10, 10, 90, 30),
        clip: { ...clip, right: 50 },
      },
    ])
  ).toBe(false)
})
