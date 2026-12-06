'use client'

import { useTranslations } from 'next-intl'
import { SITE } from '@/lib/site'

export const WORD_LOOKUP_ILLUSTRATION_SRC = '/onboarding/word-lookup.svg'

// The picture, its alt text and caption in the page's UI language.
export function useWordLookupIllustration() {
  const t = useTranslations('WordLookupIllustration')
  return {
    src: WORD_LOOKUP_ILLUSTRATION_SRC,
    alt: t('alt', { site: SITE.name }),
    caption: t('caption'),
  }
}

// What setup buys a visitor, shown beside the steps once the extension is in
// (ADR-047 #872) and as the walkthrough's last slide (#1101). Not a link:
// Continue keeps the attention.
export default function WordLookupIllustration() {
  const illustration = useWordLookupIllustration()
  return (
    <figure className="space-y-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- a static
          illustration from public/, nothing to optimize */}
      <img
        src={illustration.src}
        alt={illustration.alt}
        width={480}
        height={360}
        className="h-auto w-full max-w-xl"
      />
      <figcaption className="text-sm text-muted-foreground">
        {illustration.caption}
      </figcaption>
    </figure>
  )
}
