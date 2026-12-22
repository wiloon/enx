type SelectionRect = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>

export const PHRASE_CONFIRM_SIZE = 32
const GAP = 7

export function phraseConfirmPosition(
  lines: SelectionRect[],
  forward: boolean,
  viewport: { width: number; height: number }
): { top: number; left: number } {
  const size = PHRASE_CONFIRM_SIZE
  const clampX = (x: number) => Math.max(0, Math.min(x, viewport.width - size))
  const clampY = (y: number) => Math.max(0, Math.min(y, viewport.height - size))
  const endpoint = forward ? lines.at(-1) : lines[0]
  if (!endpoint) return { top: clampY(4), left: clampX(4) }

  const left = clampX((forward ? endpoint.right : endpoint.left) - size / 2)
  const below = endpoint.bottom + GAP
  const above = endpoint.top - GAP - size
  const fits = (x: number, y: number, gap: number) =>
    y >= 0 &&
    y + size <= viewport.height &&
    lines.every(
      line =>
        x + size + gap <= line.left ||
        x >= line.right + gap ||
        y + size + gap <= line.top ||
        y >= line.bottom + gap
    )

  // Prefer the endpoint line, then search the edges of all selected lines.
  for (const top of [below, above]) {
    if (fits(left, top, GAP)) return { left, top }
  }
  // If the requested gap cannot fit, try touching edges before overlapping.
  for (const gap of [GAP, 0]) {
    const xs = [
      left,
      0,
      clampX(viewport.width),
      ...lines.flatMap(line => [
        clampX(line.left - size - gap),
        clampX(line.right + gap),
      ]),
    ]
    const ys = [
      clampY(below),
      clampY(above),
      0,
      clampY(viewport.height),
      ...lines.flatMap(line => [
        clampY(line.top - size - gap),
        clampY(line.bottom + gap),
      ]),
    ]
    const candidates = ys
      .flatMap(top => xs.map(x => ({ top, left: x })))
      .filter(candidate => fits(candidate.left, candidate.top, gap))
      .sort(
        (a, b) =>
          Math.hypot(a.left - left, a.top - below) -
          Math.hypot(b.left - left, b.top - below)
      )
    if (candidates.length) return candidates[0]
  }
  return { left, top: clampY(below) }
}
