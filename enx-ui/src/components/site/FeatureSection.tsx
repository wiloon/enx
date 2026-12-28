import { useTranslations } from 'next-intl'
import FeatureRows, { type Feature } from './FeatureRows'

export default function FeatureSection() {
  const t = useTranslations('Landing.Features')
  // Reading features only; Rephrase is a writing tool and lives in Help.
  const features: Feature[] = [
    {
      title: t('clickTitle'),
      body: t('clickBody'),
      imageAlt: t('clickAlt'),
      image: {
        src: '/landing/click-word-illustration.webp',
        width: 1604,
        height: 980,
      },
    },
    {
      title: t('translateTitle'),
      body: t('translateBody'),
      imageAlt: t('translateAlt'),
      image: {
        src: '/landing/translate-sentence-illustration.webp',
        width: 1605,
        height: 980,
      },
    },
    {
      title: t('underlineTitle'),
      body: t('underlineBody'),
      imageAlt: t('underlineAlt'),
      image: {
        src: '/landing/word-highlight-illustration.webp',
        width: 1604,
        height: 981,
      },
    },
  ]
  return (
    <section
      id="features"
      className="scroll-mt-16 mx-auto max-w-6xl px-4 py-16 sm:px-6"
    >
      {/* Old #compare links now land on the walkthrough heading. */}
      <h2
        id="compare"
        className="scroll-mt-20 text-center text-3xl font-bold tracking-tight"
      >
        {t('heading')}
      </h2>
      <p className="mx-auto mt-3 max-w-2xl text-center text-muted-foreground">
        {t('intro')}
      </p>
      <FeatureRows rows={features} />
    </section>
  )
}
