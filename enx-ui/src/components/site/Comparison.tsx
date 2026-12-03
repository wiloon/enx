import { useTranslations } from 'next-intl'
import FeatureRows, { type Feature } from './FeatureRows'

export default function Comparison() {
  const t = useTranslations('Landing.Comparison')
  // Catglish against two categories of tool. No competitor is named (#1163).
  const differences: Feature[] = [
    {
      title: t('lookupTitle'),
      body: t('lookupBody'),
      imageAlt: t('lookupAlt'),
      image: {
        src: '/landing/vs-lookup-extension.svg',
        width: 720,
        height: 440,
      },
    },
    {
      title: t('translatorTitle'),
      body: t('translatorBody'),
      imageAlt: t('translatorAlt'),
      image: {
        src: '/landing/vs-full-page-translator.svg',
        width: 720,
        height: 440,
      },
    },
  ]
  return (
    <section
      id="compare"
      className="scroll-mt-16 mx-auto max-w-6xl px-4 py-16 sm:px-6"
    >
      <h2 className="text-center text-3xl font-bold tracking-tight">
        {t('heading')}
      </h2>
      <FeatureRows rows={differences} />
    </section>
  )
}
