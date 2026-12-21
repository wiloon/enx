// Inspect Rollup's emitted module membership, including dynamically loaded chunks.
export function checkAuthChunks(provider, bundle) {
  const opposite = provider === 'clerk' ? 'logto' : 'clerk'
  const sdk = (id, name) => id.includes(`/node_modules/@${name}/`)
  const adapter = (id, name) => id.includes(`/src/lib/auth/${name}/`)
  const modules = Object.values(bundle)
    .filter(output => output.type === 'chunk')
    .flatMap(chunk => Object.keys(chunk.modules))
    .map(id => id.replaceAll('\\', '/'))
  for (const id of modules) {
    if (sdk(id, opposite) || adapter(id, opposite)) {
      throw new Error(`Unexpected auth module in ${provider} build: ${id}`)
    }
  }
  for (const [description, matches] of [
    ['SDK', id => id.includes(`/node_modules/@${provider}/chrome-extension/`)],
    ...['workerAuth.ts', 'popupAuth.tsx'].map(entry => [
      entry,
      id => adapter(id, provider) && id.endsWith('/' + entry),
    ]),
  ]) {
    if (!modules.some(matches)) {
      throw new Error(
        `Missing auth module in ${provider} build: ${description}`
      )
    }
  }
  console.log(
    `Checked ${modules.length} emitted modules for ${provider} auth isolation`
  )
}
