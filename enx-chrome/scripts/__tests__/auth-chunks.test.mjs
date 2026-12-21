import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkAuthChunks } from '../auth-chunks.mjs'

for (const [selected, opposite] of [
  ['clerk', 'logto'],
  ['logto', 'clerk'],
]) {
  const sdk = provider => `/node_modules/@${provider}/chrome-extension/index.js`
  const adapter = (provider, entry) => `/src/lib/auth/${provider}/${entry}`
  const chunks = {
    worker: {
      type: 'chunk',
      modules: {
        [sdk(selected)]: {},
        [adapter(selected, 'workerAuth.ts')]: {},
      },
    },
    popup: {
      type: 'chunk',
      modules: {
        [adapter(selected, 'popupAuth.tsx')]: {},
      },
    },
  }
  test(`accepts isolated ${selected} chunks`, () => {
    checkAuthChunks(selected, chunks)
  })
  for (const module of [
    `/node_modules/.pnpm/@${opposite}+core@1/node_modules/@${opposite}/core/index.js`,
    adapter(opposite, 'workerAuth.ts'),
    adapter(opposite, 'popupAuth.tsx'),
  ]) {
    test(`rejects ${module} in a lazy chunk`, () => {
      assert.throws(
        () =>
          checkAuthChunks(selected, {
            ...chunks,
            lazy: { type: 'chunk', modules: { [module]: {} } },
          }),
        /Unexpected auth module/
      )
    })
  }
  test(`rejects missing ${selected} popup adapter`, () => {
    assert.throws(
      () => checkAuthChunks(selected, { worker: chunks.worker }),
      /Missing auth module/
    )
  })
}
