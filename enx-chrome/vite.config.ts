import { crx, type ManifestV3Export } from '@crxjs/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'
import { defineConfig, loadEnv } from 'vite'
import manifest from './manifest.json' with { type: 'json' }
import { checkAuthChunks } from './scripts/auth-chunks.mjs'
import { gitCommit, gitVersion } from './scripts/version.mjs'
import { buildManifest } from './src/config/manifest.ts'
import {
  sentryBuildConfig,
  sentryDefine,
  sentryUploadConfig,
} from './src/config/sentryBuildConfig.ts'
import { resolveBuildTarget, stampedEnv } from './src/config/targets.ts'

// The extension version comes from the nearest chrome-v* git tag (ADR-031
// §6a, src/config/version.ts): stamped into the manifest (buildManifest) and
// exposed to the UI as __APP_VERSION__.
const version = gitVersion()
// Shown beside the version in the popup footer's hover title (PopupVersion).
const commit = gitCommit()
const builtAt = new Date().toISOString()

export default defineConfig(async ({ mode }) => {
  // Load env file based on `mode` in the current working directory.
  // Vite automatically loads .env, .env.local, .env.[mode], .env.[mode].local files
  const env = loadEnv(mode, process.cwd(), '')
  const isE2EBuild = env.ENX_E2E_BUILD === '1'

  // Which deployment this build points at: `vite build --mode production`
  // (or VITE_ENV=production) -> catglish.com, `--mode homelab` -> wiloon.lab.
  // Resolved here, at build time, and stamped into the bundle through `define`
  // below, so the bundle carries only this target -- never the whole table.
  const target = resolveBuildTarget(mode, env)
  const targetName = target.name

  // Source maps are built and uploaded only for a production build with a
  // SENTRY_AUTH_TOKEN (ADR-117 Decision 1); otherwise the plugin isn't loaded.
  const upload = sentryUploadConfig(target, env, version)

  console.log('🔧 Vite Config - mode:', mode)
  console.log('🔧 Vite Config - target:', targetName)
  console.log('🔧 Vite Config - API:', target.apiBaseUrl)
  console.log('🔧 Vite Config - UI:', target.frontendBaseUrl)

  return {
    plugins: [
      {
        name: 'check-auth-chunks',
        apply: 'build',
        generateBundle: {
          order: 'post',
          handler(_options, bundle) {
            checkAuthChunks(target.auth.provider, bundle)
          },
        },
      },
      tailwindcss(),
      react(),
      crx({
        // Cast to crx's own type: `typeof manifest` lacks `version`, which
        // only exists once buildManifest has stamped it.
        manifest: buildManifest(
          manifest,
          target,
          version
        ) as unknown as ManifestV3Export,
      }),
      ...(upload.plugin
        ? [(await import('@sentry/vite-plugin')).sentryVitePlugin(upload.plugin)]
        : []),
    ],
    define: {
      __ENX_E2E__: isE2EBuild,
      // The browser fixtures exercise recording and resume in the E2E bundle.
      ...(isE2EBuild && {
        'import.meta.env.VITE_READING_POSITIONS_ENABLED': JSON.stringify('true'),
      }),
      __APP_VERSION__: JSON.stringify(version),
      // The selected target, the only one the bundle sees (src/config/env.ts
      // reads these back).
      ...Object.fromEntries(
        Object.entries(stampedEnv(target)).map(([key, value]) => [
          `import.meta.env.${key}`,
          JSON.stringify(value),
        ])
      ),
      'import.meta.env.VITE_BUILD_TIME': JSON.stringify(builtAt),
      // No git, no commit: leave it undefined rather than stamp "null".
      'import.meta.env.VITE_BUILD_COMMIT':
        commit === null ? 'undefined' : JSON.stringify(commit),
      // The DSN and the on/off switch come from one function, so a build
      // without a stamped DSN carries no Sentry code (ADR-117 Decision 2).
      ...sentryDefine(sentryBuildConfig(target, env)),
    },
    // Ensure VITE_ prefixed env vars are exposed
    envPrefix: 'VITE_',
    server: {
      port: 5173,
      strictPort: true,
      hmr: {
        port: 5173,
      },
      cors: true,
      headers: {
        'Access-Control-Allow-Origin': '*',
      },
    },
    resolve: {
      alias: [
        ...(target.auth.provider === 'logto'
          ? ['selectWorkerAuth', 'selectPopupAuth'].map(entry => ({
              find: `@/lib/auth/${entry}`,
              replacement: resolve(
                import.meta.dirname,
                `./src/lib/auth/logto/${entry}.ts`
              ),
            }))
          : []),
        { find: '@', replacement: resolve(import.meta.dirname, './src') },
      ],
    },
    build: {
      // Separate output dir per target so a homelab build and a production build
      // can sit on disk at the same time -- each gets loaded unpacked into its
      // own Chrome profile instead of one overwriting the other.
      outDir:
        mode === 'logto-fixture' ? 'dist-logto-fixture' : `dist-${targetName}`,
      sourcemap: upload.sourcemap,
      // The large chunks are vendor code that's already appropriately code-split
      // and mostly lazy-loaded (Clerk's clerk-js + its per-feature chunks, incl.
      // the never-used Web3 wallet buttons behind a dynamic import; Sentry). The
      // 500 kB default just adds noise here -- ADR-015.
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        // crxjs only bundles the pages the manifest names. ADR-050 dropped
        // side_panel.default_path (no window-wide panel), so the Side Panel
        // page -- opened per tab via chrome.sidePanel.setOptions -- is listed
        // here instead.
        input: { sidepanel: 'sidepanel.html' },
        // Hash-only JS names so the Sentry filter's BUILD_ASSET_PATTERN can
        // accept only `assets/<8-char hash>.js` (#1693); a crafted sourceURL
        // cannot smuggle a secret into a kept frame filename.
        output: {
          entryFileNames: 'assets/[hash].js',
          chunkFileNames: 'assets/[hash].js',
        },
      },
    },
  }
})
