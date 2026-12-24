// Build-time manifest stamping: manifest.json holds everything that is the same
// in every deployment, and this fills in the deployment-specific origins from
// the selected target (see targets.ts) and the version from git tags
// (see version.ts).
// Called from vite.config.ts.

import { createHash } from 'node:crypto'
import {
  clerkFrontendApiHost,
  type Target,
  type TargetName,
} from './targets.ts'

interface ContentScript {
  matches?: string[]
  [key: string]: unknown
}

interface Manifest {
  permissions?: string[]
  host_permissions?: string[]
  content_scripts?: ContentScript[]
  [key: string]: unknown
}

const unique = (values: string[]): string[] => [...new Set(values)]

export function extensionId(key: string): string {
  return createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)))
}

export function buildManifest(
  base: Manifest,
  target: Target,
  version: string
): Manifest {
  if (target.manifestKey && typeof base.key === 'string' &&
      extensionId(target.manifestKey) === extensionId(base.key)) {
    throw new Error('VITE_CN_MANIFEST_KEY must differ from the global extension key')
  }
  const uiPatterns = target.uiOrigins.map(origin => `${origin}/*`)
  const rssxPatterns = target.rssxOrigins.map(origin => `${origin}/*`)
  const sitePatterns = target.contentScriptOrigins.map(origin => `${origin}/*`)
  const authHosts: string[] = []
  if (target.auth.provider === 'clerk') {
    const clerkHost = clerkFrontendApiHost(target.auth.publishableKey)
    // Cookie events require portless host access.
    const cookieHost = new URL(target.auth.syncHost)
    cookieHost.port = ''
    authHosts.push(`${cookieHost.origin}/*`)
    if (clerkHost) authHosts.push(`https://${clerkHost}/*`)
  } else {
    authHosts.push(`${new URL(target.auth.endpoint).origin}/*`)
  }

  // So a non-production build is recognisable in chrome://extensions and in the
  // toolbar, instead of two identical-looking "Catglish" entries. The name is a
  // _locales placeholder; Chrome substitutes it with the suffix after it.
  const NAME_SUFFIX: Partial<Record<TargetName, string>> = {
    production: '',
    'production-cn': ' (CN)',
    'homelab-cn': ' (Lab CN)',
    homelab: ' (Lab)',
    'homelab-test': ' (Lab Test)',
  }
  const nameSuffix = NAME_SUFFIX[target.name] ?? ' (Dev)'

  const hostPermissions = unique([
    ...(base.host_permissions ?? []),
    `${target.apiBaseUrl}/*`,
    ...uiPatterns,
    `${new URL(target.frontendBaseUrl).origin}/*`,
    ...authHosts,
    // The E2E helpers read the fixture tab's URL (ADR-119); RSSX needs no
    // host permission to receive the content script.
    ...sitePatterns,
  ])

  const contentScripts = (base.content_scripts ?? []).map((script, index) =>
    index === 0
      ? {
          ...script,
          matches: unique([
            ...(script.matches ?? []),
            ...rssxPatterns,
            ...sitePatterns,
            ...uiPatterns,
          ]),
        }
      : script
  )

  return {
    ...base,
    ...(target.manifestKey ? { key: target.manifestKey } : {}),
    name: `${base.name as string}${nameSuffix}`,
    // The same tag-derived version also feeds __APP_VERSION__, so the two can
    // never disagree.
    version,
    permissions: unique([
      ...(base.permissions ?? []).filter(
        permission => permission !== 'cookies' && permission !== 'identity'
      ),
      target.auth.provider === 'clerk' ? 'cookies' : 'identity',
    ]),
    host_permissions: hostPermissions,
    content_scripts: contentScripts,
    // ADR-019: exactly the enx-ui origins, never more.
    externally_connectable: { matches: uiPatterns },
    // adr-034: content_scripts[0].matches only lists the sites that need
    // persistent auto-injection now (RSSX/enx-ui). CRXJS's content-script
    // loader dynamically imports the real bundle, and CRXJS scopes that
    // dynamic import's web_accessible_resources entry to
    // content_scripts[0].matches too (verified by inspecting the built
    // manifest -- @crxjs/vite-plugin's documented `defineDynamicResource`
    // escape hatch does NOT override this, the loader's own resource entry
    // still wins). So a page injected on demand (any other site, via
    // chrome.scripting.executeScript) has its import() blocked with
    // "Resources must be listed in the web_accessible_resources manifest
    // key". This second, wildcard entry keeps every built JS asset
    // loadable from any page regardless of that scoping -- Chrome allows a
    // resource to be covered by more than one web_accessible_resources
    // entry.
    web_accessible_resources: [
      { resources: ['assets/*'], matches: ['http://*/*', 'https://*/*'] },
    ],
  }
}
