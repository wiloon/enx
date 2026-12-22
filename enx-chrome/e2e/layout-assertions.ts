import { expect } from './fixtures'

type Bounds = { x: number; y: number; width: number; height: number }

export function expectNoOverlap(boxes: Bounds[]) {
  for (const [index, bounds] of boxes.entries()) {
    for (const other of boxes.slice(index + 1)) {
      const overlapX =
        Math.min(bounds.x + bounds.width, other.x + other.width) -
        Math.max(bounds.x, other.x)
      const overlapY =
        Math.min(bounds.y + bounds.height, other.y + other.height) -
        Math.max(bounds.y, other.y)
      expect(Math.min(overlapX, overlapY)).toBeLessThanOrEqual(0)
    }
  }
}
