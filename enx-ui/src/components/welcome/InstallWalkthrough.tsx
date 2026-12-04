'use client'

import { useEffect, useState, type FocusEvent } from 'react'
import { useTranslations } from 'next-intl'
import { SITE } from '@/lib/site'
import { useWordLookupIllustration } from './WordLookupIllustration'

const ADVANCE_MS = 5000

// Chrome's install order (#1101). The Proceed with caution slide goes when
// #560 closes, together with ENHANCED_PROTECTION_NOTE and its SVG.
const SLIDE_COUNT = 4

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

// How to install, beside the steps while the extension is missing (#1101):
// many first-time users never notice Add to Chrome on the store page.
export default function InstallWalkthrough() {
  const t = useTranslations('InstallWalkthrough')
  const lookup = useWordLookupIllustration()
  const slides = [
    {
      src: '/onboarding/install-store-listing.svg',
      alt: t('storeAlt', { site: SITE.name }),
      caption: t('storeCaption'),
    },
    {
      src: '/onboarding/install-proceed-with-caution.svg',
      alt: t('cautionAlt'),
      caption: t('cautionCaption'),
    },
    {
      src: '/onboarding/install-add-extension.svg',
      alt: t('addAlt', { site: SITE.name }),
      caption: t('addCaption'),
    },
    lookup,
  ]
  const [current, setCurrent] = useState(0)
  const [chosen, setChosen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [reducedMotion] = useState(prefersReducedMotion)

  const running = !chosen && !hovered && !focused && !reducedMotion
  useEffect(() => {
    if (!running) return
    const timer = setInterval(
      () => setCurrent((i) => (i + 1) % SLIDE_COUNT),
      ADVANCE_MS
    )
    return () => clearInterval(timer)
  }, [running])

  const leaveFocus = (e: FocusEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null))
      setFocused(false)
  }

  const slide = slides[current]
  return (
    <section
      aria-label={t('label')}
      aria-roledescription={t('roleDescription')}
      className="w-full max-w-xl space-y-3"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={leaveFocus}
    >
      <figure className="space-y-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- static
            illustrations from public/, nothing to optimize */}
        <img
          key={slide.src}
          src={slide.src}
          alt={slide.alt}
          width={480}
          height={360}
          className="h-auto w-full"
        />
        <figcaption className="text-sm text-muted-foreground">
          {slide.caption}
        </figcaption>
      </figure>
      <div role="group" aria-label={t('slides')} className="flex gap-2">
        {slides.map((s, i) => (
          <button
            key={s.src}
            type="button"
            aria-label={t('showSlide', { n: i + 1 })}
            aria-current={i === current ? 'true' : undefined}
            onClick={() => {
              setCurrent(i)
              setChosen(true)
            }}
            className={`flex size-7 items-center justify-center rounded-full border text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:opacity-80 ${
              i === current
                ? 'border-brand bg-brand text-brand-foreground'
                : 'border-input text-muted-foreground hover:border-brand hover:text-foreground'
            }`}
          >
            {i + 1}
          </button>
        ))}
      </div>
    </section>
  )
}
