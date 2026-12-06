import type { MetadataRoute } from 'next'
import { resolveEdition } from '@/lib/edition'
import { HELP_GUIDES } from '@/lib/help'
import { serverUiDefaultLanguage } from '@/lib/uiDefaultLanguage'
import {
  LOCALISED_PATHS,
  UI_LANGUAGES,
  hrefInUiLanguage,
} from '@/lib/uiLanguage'

// Read per request: SITE_URL comes from the container, not from the build.
export const dynamic = 'force-dynamic'

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = new URL(process.env.SITE_URL || 'https://enx.wiloon.lab')
    .origin
  const absolute = (path: string) => new URL(path, origin).toString()
  const defaultLanguage = serverUiDefaultLanguage()
  // The China review site serves no help guides (#1424).
  const helpPaths =
    resolveEdition(process.env.EDITION) === 'cn'
      ? []
      : ['/help', ...HELP_GUIDES.map((guide) => guide.href)]
  return [
    ...helpPaths.map((path) => ({
      url: absolute(path),
      changeFrequency: 'monthly' as const,
      priority: 0.6,
    })),
    // The localised pages (legal, beta) are listed because two review processes (Chrome Web
    // Store, Stripe) go looking for them, and because a policy nobody can
    // find is not published in any meaningful sense.
    // Each language version is a separate URL, not a toggle, so each one can
    // be linked and cited -- and so each one is indexable (ADR-096).
    ...LOCALISED_PATHS.flatMap((path) => {
      const languages = Object.fromEntries(
        UI_LANGUAGES.map((language) => [
          language,
          absolute(hrefInUiLanguage(path, language, defaultLanguage)),
        ])
      )
      return UI_LANGUAGES.map((language) => ({
        url: languages[language],
        ...(path === '/'
          ? { changeFrequency: 'monthly' as const, priority: 1 }
          : path === '/pricing'
            ? { changeFrequency: 'monthly' as const, priority: 0.8 }
            : { changeFrequency: 'yearly' as const, priority: 0.3 }),
        alternates: { languages },
      }))
    }),
  ]
}
