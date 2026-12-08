// Sets process.env values before each test of the calling file and restores
// the original environment after it.
export function withServerEnv(values: Record<string, string>): void {
  const original = { ...process.env }
  beforeEach(() => {
    Object.assign(process.env, values)
  })
  afterEach(() => {
    process.env = { ...original }
  })
}
