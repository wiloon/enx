import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTypescript from 'eslint-config-next/typescript'
import prettierRecommended from 'eslint-plugin-prettier/recommended'

const eslintConfig = [
  // Flat config does not read .eslintignore, so build output and run
  // artifacts have to be ignored here (mirrors .gitignore).
  {
    ignores: [
      '.next/',
      '.next-*/',
      'node_modules/',
      'out/',
      'build/',
      'coverage/',
      '.vercel/',
      'next-env.d.ts',
      // Playwright run artifacts, regenerated on every run
      'test-results/',
      'playwright-report/',
      'blob-report/',
      'playwright/.cache/',
    ],
  },
  ...nextVitals,
  ...nextTypescript,
  // Jest loads these two as CommonJS (package.json has no "type": "module"),
  // so require() is the correct form here.
  {
    files: ['jest.config.js', 'jest.polyfills.js'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  // The landing page is app/[locale]/page.tsx (ADR-096/105), so the rule reads
  // "/:locale" as a page matching every single-segment path and flags plain
  // <a> links (legal pages, test fixtures) to routes that do exist. The locale
  // prefix is next-intl's, not a real dynamic route.
  // Scoped to the files whose plain <a> links are intentional (legal-page
  // cross-references, and fixtures that test document navigation).
  {
    files: [
      'src/app/\\[locale\\]/**/*{En,Zh}.tsx',
      'src/components/site/__tests__/NavigationProgressBar.test.tsx',
    ],
    rules: { '@next/next/no-html-link-for-pages': 'off' },
  },
  // #1578: wait for the condition, not the clock (docs/agents/testing.md).
  // Keep in sync with enx-chrome/eslint.config.mjs.
  {
    files: ['e2e/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name='waitForTimeout']",
          message:
            'Wait for the condition the test needs (web-first expect, expect.poll, waitForURL). A wait that cannot be replaced takes `// eslint-disable-next-line no-restricted-syntax -- Fixed wait: <why>`.',
        },
      ],
    },
  },
  // Registers the `prettier` plugin, enables `prettier/prettier: error`, and
  // applies eslint-config-prettier so formatting rules from the Next/TS
  // presets do not conflict with Prettier. Must come last.
  prettierRecommended,
]

export default eslintConfig
