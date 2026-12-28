import { useTranslations } from 'next-intl'
import FeatureRows from './FeatureRows'
import { sentenceTranslationImage } from './landingImages'

export default function Comparison() {
  const t = useTranslations('Landing.Comparison')
  return (
    <section
      id="compare"
      className="scroll-mt-16 mx-auto max-w-6xl px-4 py-16 sm:px-6"
    >
      <h2 className="text-center text-3xl font-bold tracking-tight">
        {t('heading')}
      </h2>
      <FeatureRows
        rows={[
          {
            title: t('walkthroughTitle'),
            body: t('walkthroughBody'),
            imageAlt: t('walkthroughAlt'),
            image: sentenceTranslationImage,
          },
        ]}
      />
    </section>
  )
}
