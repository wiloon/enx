import { useTranslations } from 'next-intl'
import { currentEdition } from '@/lib/runtimeEnv'
import { ReadWithCatglishChip } from '@/components/ReadWithCatglishChip'

export default function HowItWorks() {
  const t = useTranslations('Landing.HowItWorks')
  const steps = [
    {
      n: 1,
      title: t('step1Title'),
      body: t(currentEdition() === 'cn' ? 'step1BodyCn' : 'step1Body'),
    },
    {
      n: 2,
      title: t('step2Title'),
      body: t.rich('step2Body', { chip: () => <ReadWithCatglishChip /> }),
    },
    { n: 3, title: t('step3Title'), body: t('step3Body') },
  ]
  return (
    <section
      id="how-it-works"
      className="scroll-mt-16 border-y border-border/60 bg-muted/40"
    >
      <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
        <h2 className="text-center text-3xl font-bold tracking-tight">
          {t('heading')}
        </h2>
        <ol className="mt-12 grid gap-8 sm:grid-cols-3">
          {steps.map((s) => (
            <li key={s.n} className="text-center">
              <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-brand text-sm font-semibold text-brand-foreground">
                {s.n}
              </span>
              <h3 className="mt-4 font-semibold">{s.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{s.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}
